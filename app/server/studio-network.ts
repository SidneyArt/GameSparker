import { AsyncLocalStorage } from 'node:async_hooks';
import { lookup } from 'node:dns/promises';
import type { LookupFunction, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import ipaddr from 'ipaddr.js';
import { Agent, Dispatcher1Wrapper, type Dispatcher } from 'undici';
import { AppError } from './config.ts';

export type StudioModelForward = (port: number, signal: AbortSignal) => Promise<Duplex>;
const outbound = new AsyncLocalStorage<{ network: StudioNetwork; forward?: StudioModelForward }>();
const defaultFetch = globalThis.fetch;
const sshModelHost = 'ssh.localhost';
let installed = false;

function hostname(value: string) { return value.replace(/^\[|\]$/g, '').toLowerCase(); }

function publicAddress(address: string) {
  return ipaddr.isValid(address) && ipaddr.process(address).range() === 'unicast';
}

const blocked = () => new AppError(400, '此连接需要网页工作区可以访问的公网地址。');

export async function studioModelSocketLookup(value: string): Promise<LookupFunction | undefined> {
  const network = outbound.getStore()?.network;
  if (!network) return undefined;
  const url = network.modelUrl(value);
  if (url.hostname === sshModelHost) throw blocked();
  const answer = await network.pin(url, ['http:', 'https:']);
  return (_host, options, done) => {
    if (options.all) done(null, [answer]);
    else done(null, answer.address, answer.family);
  };
}

export function hasStudioModelForward(value: string) {
  const scope = outbound.getStore();
  return Boolean(scope?.forward && URL.parse(value)?.hostname === sshModelHost);
}

export class StudioNetwork {
  private readonly trusted: URL[];
  private readonly dispatcher: Dispatcher;

  constructor(trusted: string[] = []) {
    this.trusted = trusted.map(value => new URL(value));
    const publicLookup: LookupFunction = (host, opts, done) => {
      void this.resolve(host, false, opts.family === 4 || opts.family === 6 ? opts.family : 0).then(answers => {
        if (opts.all) done(null, answers);
        else done(null, answers[0].address, answers[0].family);
      }, cause => done(Object.assign(new Error('Studio destination is unavailable'), { code: 'EHOSTUNREACH', cause }), ''));
    };
    this.dispatcher = new Dispatcher1Wrapper(new Agent({
      connect: { lookup: publicLookup, timeout: 10_000 }, connections: 4, pipelining: 1,
    }));
    if (!installed) {
      installed = true;
      // Provider SDKs and the in-house model adapters share the same request policy.
      globalThis.fetch = (input, init) => {
        const scope = outbound.getStore();
        return scope ? scope.network.fetch(input, init, scope.forward) : defaultFetch(input, init);
      };
    }
  }

  run<T>(work: () => T, forward?: StudioModelForward): T { return outbound.run({ network: this, forward }, work); }
  async close() { await this.dispatcher.destroy(); }

  private isTrusted(url: URL) {
    return this.trusted.some(entry => entry.protocol === url.protocol && entry.host === url.host &&
      (entry.pathname === '/' || url.pathname === entry.pathname || url.pathname.startsWith(entry.pathname.replace(/\/$/, '') + '/')));
  }

  async resolve(host: string, trusted = false, family: 4 | 6 | 0 = 0) {
    const answers = await lookup(hostname(host), { all: true, family }).catch(() => []);
    if (!answers.length || (!trusted && answers.some(({ address }) => !publicAddress(address)))) throw blocked();
    return answers;
  }

  // Resolve the destination once. Socket-based clients connect to the returned numeric address.
  async pin(url: URL, protocols: readonly string[]) {
    if (!protocols.includes(url.protocol) || !url.hostname || url.password || url.hash) throw blocked();
    const [answer] = await this.resolve(url.hostname, this.isTrusted(url));
    return answer;
  }

  modelUrl(value: string) {
    const url = URL.parse(value);
    if (!url || url.username || url.password || url.hash || !['http:', 'https:'].includes(url.protocol)) throw blocked();
    if (url.hostname === sshModelHost) {
      const scope = outbound.getStore();
      if (scope?.network === this && scope.forward && url.protocol === 'http:') return url;
      throw new AppError(400, 'SSH 本机模型地址只能用于已连接的 SSH 主机。');
    }
    if (!this.isTrusted(url) && (url.protocol !== 'https:' ||
      (ipaddr.isValid(hostname(url.hostname)) && !publicAddress(hostname(url.hostname))))) throw blocked();
    return url;
  }

  private async fetch(input: string | URL | Request, init?: RequestInit, forward?: StudioModelForward) {
    const url = this.modelUrl(input instanceof Request ? input.url : String(input));
    const settings: RequestInit & { dispatcher?: Dispatcher } = { ...init, redirect: 'error' };
    if (url.hostname === sshModelHost && forward) {
      const port = Number(url.port || 80);
      const signal = init?.signal ?? (input instanceof Request ? input.signal : new AbortController().signal);
      const origin = `http://127.0.0.1:${port}`;
      const dispatcher = new Agent({ connections: 1, pipelining: 0, connect(_options, callback) {
        void forward(port, signal).then(socket => callback(null, socket as Socket), error => callback(error, null));
      } });
      // The model job provides its own deadline. Local video generation can take several minutes to send headers.
      settings.dispatcher = new Dispatcher1Wrapper(dispatcher.compose(dispatch =>
        (options, handler) => dispatch({ ...options, origin, headersTimeout: 0, bodyTimeout: 0 }, handler)));
      try { return await defaultFetch(input, settings); }
      finally { void dispatcher.close().catch(() => {}); }
    }
    if (!this.isTrusted(url)) settings.dispatcher = this.dispatcher;
    else delete settings.dispatcher;
    return defaultFetch(input, settings);
  }
}
