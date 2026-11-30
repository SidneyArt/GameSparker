import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { AppError } from './config.ts';
import { maxImageBytes } from './files.ts';

/** The service receives the URL from a generation provider. Pin a public DNS answer at each hop. */
export async function downloadMediaArtifact(source: string, signal: AbortSignal, unlimitedAssets = false) {
  let next = source;
  for (let redirect = 0; redirect < 5; redirect++) {
    signal.throwIfAborted();
    const url = URL.parse(next);
    if (!url || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
      || isIP(url.hostname.replace(/^\[|\]$/g, ''))) break;
    const answers = await lookup(url.hostname, { all: true });
    const address = answers.find(item => ipaddr.process(item.address).range() === 'unicast');
    if (!address) break;
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      get(url, { signal, agent: false, family: address.family, lookup: (_host, _options, done) => done(null, address.address, address.family) }, resolve)
        .once('error', reject);
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
      response.destroy();
      if (!response.headers.location) break;
      next = new URL(response.headers.location, url).href;
      continue;
    }
    if (response.statusCode !== 200) { response.destroy(); throw new AppError(502, '无法下载供应商生成的素材。'); }
    if (!unlimitedAssets && Number(response.headers['content-length']) > maxImageBytes) {
      response.destroy(); throw new AppError(413, '生成素材超过项目文件的 24 MiB 上限。');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (!unlimitedAssets && size > maxImageBytes) throw new AppError(413, '生成素材超过项目文件的 24 MiB 上限。');
      chunks.push(chunk);
    }
    if (!size) throw new AppError(502, '供应商返回了空结果。');
    return Buffer.concat(chunks, size);
  }
  throw new AppError(502, '供应商返回了无效的结果地址。');
}
