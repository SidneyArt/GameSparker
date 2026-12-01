import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { BuiltinModel, BuiltinProviderInput } from '../shared/builtin-models.ts';
import type { ModelScopeAuthorization, ModelScopeStatus } from '../shared/modelscope.ts';
import { AppError } from './config.ts';

const issuer = 'https://www.modelscope.cn';
export const modelScopeInferenceUrl = 'https://api-inference.modelscope.cn/v1';
const scopes = ['openid', 'profile', 'api-inference'];
const route = '/api/studio/modelscope';
const callback = '/auth/callback';
const lifetime = 8 * 60_000;
const secret = () => randomBytes(32).toString('base64url');
const challengeSchema = z.string().regex(/^[\w-]{43}$/);
const callbackSchema = z.object({ state: challengeSchema, code: z.string().min(1).max(2048).optional(),
  error: z.string().max(256).optional() });
const tokenSchema = z.object({
  access_token: z.string().min(1).max(8192).regex(/^[A-Za-z0-9._~+/-]+=*$/),
  token_type: z.string().regex(/^Bearer$/i).optional(),
  expires_in: z.coerce.number().int().positive().default(3600),
  scope: z.string().optional(),
});
const userSchema = z.object({
  sub: z.string().min(1),
  preferred_username: z.string().trim().nullish(),
  name: z.string().trim().nullish(),
});
const modelNames = [
  'Qwen/Qwen3.8-27B', 'deepseek-ai/DeepSeek-V4.1-Flash', 'Qwen/Qwen3.8-Flash-Next',
  'Qwen/Qwen3.5-35B-A3B', 'Qwen/Qwen3.5-27B',
];
const models: BuiltinModel[] = modelNames.map(model => ({
  id: 'modelscope:' + model, model, name: model.split('/')[1], context: 32768, input: ['text', 'image'],
}));

export interface ModelScopeOAuthConfig {
  clientId: string;
  clientSecret: string;
  origin: string;
}

export function readModelScopeOAuth(origin: string | undefined, env: NodeJS.ProcessEnv): ModelScopeOAuthConfig | undefined {
  const clientId = env.OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.OAUTH_CLIENT_SECRET?.trim();
  const enabledScopes = new Set(env.OAUTH_SCOPES?.trim().split(/\s+/));
  if (!origin || !clientId || !clientSecret || !scopes.every(scope => enabledScopes.has(scope))) return;
  return { clientId, clientSecret, origin: new URL(origin).origin };
}

type Failure = Extract<ModelScopeStatus, { status: 'failed' }>['reason'];
type Grant = { account: string; expiresAt: number; key: string };
type Browser = { grant?: Grant; attempt?: Attempt; failure?: { reason: Failure; expiresAt: number } };
type Attempt = { browser: Browser; expiresAt: number; challenge: string; opened: boolean; proof?: string };

function proofCookie(header: string | undefined, name: string) {
  const prefix = name + '=';
  const matches = header?.split(';').map(part => part.trim()).filter(part => part.startsWith(prefix));
  if (matches?.length === 1) return matches[0].slice(prefix.length);
}

async function upstream(url: string, init: RequestInit) {
  const response = await fetch(issuer + url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('ModelScope authorization request failed');
  return response.json();
}

export function installStudioModelScope(app: FastifyInstance, config: ModelScopeOAuthConfig | undefined,
  identity: (request: FastifyRequest) => string) {
  const browsers = new Map<string, Browser>();
  const challenges = new Map<string, Attempt>();
  const secure = config?.origin.startsWith('https://');
  const cookie = secure ? '__Host-gs-modelscope-proof' : 'gs-modelscope-proof';
  const redirectUri = config && new URL(callback, config.origin).href;
  const writeProof = (reply: FastifyReply, value: string, age: number) => reply.header('Set-Cookie',
    `${cookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`);
  const noCache = (reply: FastifyReply) => reply.header('Cache-Control', 'private, no-store');
  function clearAttempt(browser: Browser) {
    if (browser.attempt) challenges.delete(browser.attempt.challenge);
    delete browser.attempt;
  }
  function liveBrowser(login: string, now = Date.now()) {
    const browser = browsers.get(login);
    if (!browser) return;
    if (browser.attempt && browser.attempt.expiresAt <= now) {
      if (browser.attempt.opened) browser.failure = { reason: 'expired', expiresAt: now + lifetime };
      clearAttempt(browser);
    }
    if (browser.grant && browser.grant.expiresAt <= now) delete browser.grant;
    if (browser.failure && browser.failure.expiresAt <= now) delete browser.failure;
    if (browser.grant || browser.attempt || browser.failure) return browser;
    browsers.delete(login);
  }
  function status(login: string): ModelScopeStatus {
    if (!config) return { status: 'unavailable' };
    const browser = liveBrowser(login);
    if (browser?.attempt?.opened) return { status: 'authorizing' };
    if (browser?.grant) return { status: 'connected', account: browser.grant.account, expiresAt: browser.grant.expiresAt };
    return browser?.failure ? { status: 'failed', reason: browser.failure.reason } : { status: 'disconnected' };
  }
  function provider(login: string): BuiltinProviderInput | undefined {
    const grant = liveBrowser(login)?.grant;
    if (grant) return { id: 'modelscope', name: 'ModelScope', url: modelScopeInferenceUrl, key: grant.key, enabled: true, models };
  }
  if (!config || !redirectUri) return { status, provider };
  const embedded = new URL(config.origin).hostname.endsWith('.ms.show');
  function authorization(state: string) {
    const url = new URL(issuer + '/oauth/authorize');
    url.search = new URLSearchParams({ client_id: config!.clientId, redirect_uri: redirectUri!,
      response_type: 'code', scope: scopes.join(' '), state }).toString();
    return url.href;
  }

  function attemptFor(login: string, opened: boolean) {
    const existing = liveBrowser(login);
    if (!existing && browsers.size >= 2048) throw new AppError(503, '魔搭授权暂时繁忙，请稍后重试。');
    const browser = existing ?? {};
    if (!opened && browser.attempt && (browser.attempt.opened || browser.attempt.expiresAt - Date.now() > 10_000)) {
      return browser.attempt;
    }
    clearAttempt(browser);
    if (opened) delete browser.failure;
    const attempt = { browser, expiresAt: Date.now() + lifetime, challenge: secret(), opened };
    browser.attempt = attempt;
    browsers.set(login, browser);
    challenges.set(attempt.challenge, attempt);
    return attempt;
  }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const login of browsers.keys()) liveBrowser(login, now);
  }, 60_000).unref();
  app.addHook('onClose', async () => { clearInterval(sweep); });

  app.get(route, (request, reply) => {
    noCache(reply);
    return status(identity(request));
  });
  if (embedded) app.post(route + '/prepare', (request, reply) => {
    noCache(reply);
    const login = identity(request);
    if (liveBrowser(login)?.grant) return null;
    const { challenge, expiresAt } = attemptFor(login, false);
    return { authorization: authorization(challenge), state: challenge, expiresAt } satisfies ModelScopeAuthorization;
  });
  app.post(route + '/start', (request, reply) => {
    noCache(reply);
    const login = identity(request);
    if (embedded && request.body !== undefined) {
      const { state } = z.object({ state: challengeSchema }).parse(request.body);
      const attempt = liveBrowser(login)?.attempt;
      if (attempt?.challenge === state) {
        attempt.opened = true;
        delete attempt.browser.failure;
      }
      return status(login);
    }
    const { challenge } = attemptFor(login, true);
    return embedded ? { authorization: authorization(challenge) } : { path: route + '/authorize?launch=' + challenge };
  });
  app.delete(route, (request, reply) => {
    noCache(reply);
    const login = identity(request);
    const browser = browsers.get(login);
    if (browser) clearAttempt(browser);
    browsers.delete(login);
    return { status: 'disconnected' } satisfies ModelScopeStatus;
  });

  app.get(route + '/authorize', (request, reply) => {
    noCache(reply);
    // This navigation comes from the workspace. The popup has a different cookie
    // partition, so a top-level proof cookie is issued before leaving for OAuth.
    if (embedded || request.method !== 'GET' || request.headers['sec-fetch-site'] !== 'same-origin' ||
        request.headers['sec-fetch-mode'] !== 'navigate' || request.headers['sec-fetch-dest'] !== 'document') {
      throw new AppError(403, '请从网页工作区发起魔搭授权。');
    }
    const { launch } = z.object({ launch: challengeSchema }).parse(request.query);
    const attempt = challenges.get(launch);
    if (!attempt || attempt.proof || attempt.expiresAt <= Date.now()) throw new AppError(400, '魔搭授权已过期，请重新登录。');
    challenges.delete(launch);
    attempt.challenge = secret();
    attempt.proof = secret();
    challenges.set(attempt.challenge, attempt);
    writeProof(reply, attempt.proof, Math.ceil(lifetime / 1000));
    return reply.redirect(authorization(attempt.challenge));
  });

  async function finish(attempt: Attempt, { state, code, error }: z.infer<typeof callbackSchema>) {
    challenges.delete(state);
    const { browser } = attempt;
    attempt.opened = true;
    function failed(reason: Failure) {
      if (browser.attempt === attempt) {
        clearAttempt(browser);
        browser.failure = { reason, expiresAt: Date.now() + lifetime };
      }
      return false;
    }
    if (error || !code) return failed(error === 'access_denied' ? 'denied' : 'service');
    try {
      const token = tokenSchema.parse(await upstream('/oauth/token', {
        method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code,
          redirect_uri: redirectUri!, client_id: config!.clientId, client_secret: config!.clientSecret }),
      }));
      if (token.scope !== undefined && !token.scope.split(/\s+/).includes('api-inference')) return failed('denied');
      const expiresAt = Date.now() + Math.min(token.expires_in, 30 * 86400) * 1000;
      const user = userSchema.parse(await upstream('/oauth/userinfo', { headers: { Authorization: 'Bearer ' + token.access_token } }));
      if (browser.attempt !== attempt) return false;
      if (attempt.expiresAt <= Date.now() || expiresAt <= Date.now()) return failed('expired');
      browser.grant = { key: token.access_token, account: (user.preferred_username || user.name || 'ModelScope').slice(0, 160), expiresAt };
      clearAttempt(browser);
      return true;
    } catch {
      return failed('service');
    }
  }

  app.get(callback, async (request, reply) => {
    noCache(reply);
    const result = (connected: boolean) => reply.redirect(route + (connected ? '/result?connected=1' : '/result'), 303);
    const parsed = callbackSchema.safeParse(request.query);
    if (request.method !== 'GET' || !parsed.success) return result(false);
    if (embedded) {
      // ModelScope forwards callback navigations into its Studio iframe. A same-origin
      // POST there has the signed workspace cookie in the initiating browser partition.
      const nonce = secret();
      return reply.type('text/html; charset=utf-8')
        .header('Content-Security-Policy', `default-src 'none'; connect-src 'self'; frame-ancestors https://modelscope.cn https://www.modelscope.cn; script-src 'nonce-${nonce}'`)
        .send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Game Sparker · ModelScope</title>
          <p id="status">正在确认魔搭授权…</p><script nonce="${nonce}">
            const query = new URLSearchParams(location.search);
            const payload = Object.fromEntries(['state', 'code', 'error'].filter(key => query.has(key)).map(key => [key, query.get(key)]));
            history.replaceState(null, '', location.pathname);
            fetch('${route}/complete', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)})
              .then(async response => response.ok && (await response.json()).connected)
              .catch(() => false).then(connected => {
                document.getElementById('status').textContent = connected
                  ? '已连接魔搭，可以关闭此页并返回 Game Sparker。' : '魔搭授权未完成，请返回原工作区重试。';
              });
          </script></html>`);
    }
    const attempt = challenges.get(parsed.data.state);
    const proof = challengeSchema.safeParse(proofCookie(request.headers.cookie, cookie));
    if (!attempt?.proof || attempt.expiresAt <= Date.now() || !proof.success ||
        !timingSafeEqual(Buffer.from(attempt.proof), Buffer.from(proof.data))) return result(false);
    writeProof(reply, '', 0);
    return result(await finish(attempt, parsed.data));
  });

  if (embedded) app.post(route + '/complete', { bodyLimit: 8192 }, async (request, reply) => {
    noCache(reply);
    const login = identity(request);
    const input = callbackSchema.parse(request.body);
    const attempt = challenges.get(input.state);
    if (!attempt || liveBrowser(login)?.attempt !== attempt) return { connected: false };
    return { connected: await finish(attempt, input) };
  });

  app.get(route + '/result', (request, reply) => {
    const connected = (request.query as { connected?: string }).connected === '1';
    const nonce = secret();
    const message = connected ? '已连接魔搭。可以关闭此页并返回 Game Sparker。' : '魔搭授权未完成。请关闭此页并返回 Game Sparker 重试。';
    return noCache(reply).type('text/html; charset=utf-8')
      .header('Content-Security-Policy', `default-src 'none'; frame-ancestors 'none'; script-src 'nonce-${nonce}'`)
      .send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Game Sparker · ModelScope</title><p>${message}</p>${connected ? `<script nonce="${nonce}">window.close()</script>` : ''}</html>`);
  });
  return { status, provider };
}
