import { readdir, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const assets = new URL('../dist/assets/', import.meta.url);
const brotli = promisify(brotliCompress);
const gzipFile = promisify(gzip);

for (const entry of await readdir(assets, { withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|css|wasm)$/.test(entry.name)) continue;
  const file = new URL(entry.name, assets);
  const data = await readFile(file);
  if (data.length < 1024) continue;
  const [br, gz] = await Promise.all([
    brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
    gzipFile(data),
  ]);
  if (br.length < data.length) await writeFile(new URL(entry.name + '.br', assets), br);
  if (gz.length < data.length) await writeFile(new URL(entry.name + '.gz', assets), gz);
}
