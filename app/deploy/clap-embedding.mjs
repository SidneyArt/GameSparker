import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AutoProcessor, AutoTokenizer, ClapAudioModelWithProjection, ClapTextModelWithProjection, env } from '@huggingface/transformers';

const name = 'Xenova/clap-htsat-unfused';
const revision = 'c28f2883575e590e04d3146ff0713c2448d691ba';
const options = { revision, dtype: 'q8', device: 'cpu', session_options: { intraOpNumThreads: 3, interOpNumThreads: 1 } };
const maxAudioBytes = 48_000 * 10 * Float32Array.BYTES_PER_ELEMENT;
env.cacheDir = join(homedir(), '.cache', 'gamesparker-clap');

let models;
let serial = Promise.resolve();
function load() {
  models ??= Promise.all([
    AutoTokenizer.from_pretrained(name, { revision }), AutoProcessor.from_pretrained(name, { revision }),
    ClapTextModelWithProjection.from_pretrained(name, options), ClapAudioModelWithProjection.from_pretrained(name, options),
  ]).catch(cause => { models = undefined; throw cause; });
  return models;
}

async function read(request, maximum) {
  const chunks = [];
  let count = 0;
  for await (const chunk of request) {
    count += chunk.length;
    if (count > maximum) throw new Error('Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const app = createServer({ requestTimeout: 45_000, headersTimeout: 10_000 }, async (request, response) => {
  function reply(status, data) {
    if (!response.destroyed) response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  }
  if (request.url === '/health' && request.method === 'GET') return reply(200, { model: name, revision });
  if (request.method !== 'POST' || !['/text', '/audio'].includes(request.url)) return reply(404, { error: 'Not found.' });
  try {
    const audio = request.url === '/audio';
    const bytes = await read(request, audio ? maxAudioBytes : 8192);
    const data = audio ? bytes : JSON.parse(bytes.toString('utf8')).text;
    if (audio ? !bytes.length || bytes.length % 4 : typeof data !== 'string' || !data.trim()) return reply(400, { error: 'Invalid input.' });
    const work = serial.then(async () => {
      const [tokenizer, processor, textModel, audioModel] = await load();
      if (audio) {
        const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
        if (samples.some(value => !Number.isFinite(value))) throw new Error('Invalid PCM.');
        const inputs = await processor(samples);
        return (await audioModel(inputs)).audio_embeds.data;
      }
      const inputs = tokenizer([data], { padding: true, truncation: true });
      return (await textModel(inputs)).text_embeds.data;
    });
    serial = work.then(() => {}, () => {});
    return reply(200, { embedding: Array.from(await work) });
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : 'Unexpected CLAP error');
    return reply(502, { error: 'Audio embedding failed.' });
  }
});

await load();
app.listen(Number(process.env.GAMESPARKER_CLAP_PORT || 8783), '127.0.0.1', () => console.log(name + ' ready'));
