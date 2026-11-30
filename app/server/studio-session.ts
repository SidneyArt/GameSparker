import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './config.ts';

declare module 'fastify' {
  interface FastifyRequest { studioSession: string | undefined }
}

interface StudioSessionOptions {
  secret: Uint8Array;
  origin?: string;
  maxAgeSeconds?: number;
}

const bootstrapPath = '/api/bootstrap';
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
const signedSession = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

function parseOrigin(value: string) {
  const parsed = URL.parse(value);
  if (!parsed || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return;
  if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopbackHosts.has(parsed.hostname))) return parsed;
}

function requestOrigin(request: FastifyRequest, configured?: URL) {
  const authority = request.headers.host;
  const received = authority && URL.parse('http://' + authority);
  if (!received || received.username || received.password || received.pathname !== '/' || received.search || received.hash) return;
  if (!configured) return loopbackHosts.has(received.hostname) ? received : undefined;
  if (received.host === configured.host) return configured;
  // The gateway can route to a private authority. Browser fetch metadata still
  // distinguishes same-origin app requests, and writes must also match Origin.
  const site = request.headers['sec-fetch-site'];
  if (configured.protocol === 'https:' && (site === 'same-origin' ||
    (!site && (request.headers.origin === configured.origin ||
      (request.routeOptions.url === bootstrapPath && request.headers['x-gamesparker-workspace'] === '1'))))) return configured;
}

function cookieValue(header: string | undefined, key: string) {
  const prefix = key + '=';
  const matching = header?.split(';').map(part => part.trim()).filter(part => part.startsWith(prefix));
  return matching?.length === 1 ? matching[0].slice(prefix.length) : undefined;
}

export function installStudioSessions(app: FastifyInstance, { secret, origin, maxAgeSeconds = 30 * 24 * 60 * 60 }: StudioSessionOptions) {
  if (secret.byteLength < 32) throw new Error('The Studio session secret must contain at least 32 bytes.');
  const configured = origin ? parseOrigin(origin) : undefined;
  if (origin && !configured) throw new Error('The Studio origin must be an HTTPS or loopback HTTP origin.');
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1) throw new Error('Invalid Studio session lifetime.');
  const key = Buffer.from(secret);
  const sign = (scope: string, id: string, expiry: string) => createHmac('sha256', key)
    .update('gamesparker/studio-session/v1\0' + scope + '\0' + id + '.' + expiry).digest('base64url');

  app.decorateRequest('studioSession', undefined);
  app.addHook('onRequest', async (request, reply) => {
    const scope = requestOrigin(request, configured);
    const originHeader = request.headers.origin;
    const site = request.headers['sec-fetch-site'];
    if (!safeMethods.has(request.method) && (!scope || originHeader !== scope.origin || (site && site !== 'same-origin'))) {
      throw new AppError(403, '请在当前网页工作区内操作。');
    }
    if (!scope || (originHeader && originHeader !== scope.origin) || site === 'cross-site' || site === 'same-site') return;

    const secure = scope.protocol === 'https:';
    const cookie = secure ? '__Host-gs-studio-session' : 'gs-studio-session';
    const now = Math.floor(Date.now() / 1000);
    const existing = cookieValue(request.headers.cookie, cookie)?.match(signedSession);
    if (existing && Number(existing[2]) > now) {
      const [, id, expires, signature] = existing;
      if (timingSafeEqual(Buffer.from(signature), Buffer.from(sign(scope.origin, id, expires)))) request.studioSession = id;
    }

    if (request.studioSession || request.method !== 'GET' || request.routeOptions.url !== bootstrapPath) return;
    const id = randomUUID();
    const expires = String(now + maxAgeSeconds);
    const value = id + '.' + expires + '.' + sign(scope.origin, id, expires);
    const attributes = secure ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Strict';
    request.studioSession = id;
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Set-Cookie', `${cookie}=${value}; Path=/; HttpOnly; ${attributes}; Max-Age=${maxAgeSeconds}`);
  });
}
