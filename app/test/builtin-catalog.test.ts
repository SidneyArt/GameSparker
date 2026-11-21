import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentSettings, builtinCatalogSchema } from '../server/agent-settings.ts';
import { readConfig } from '../server/config.ts';
import type { BuiltinProviderInput } from '../shared/builtin-models.ts';

const base = { DATABASE_URL: 'postgresql://localhost/test', GAMESPARKER_PI_URL: 'https://first.test/v1',
  GAMESPARKER_PI_MODEL: 'chat', GAMESPARKER_PI_KEY: 'from-environment', GAMESPARKER_PI_LOCAL_URL: 'http://127.0.0.1:8002/v1',
  GAMESPARKER_PI_LOCAL_MODEL: 'on-host' };
const upstream: BuiltinProviderInput = { id: 'other', name: '另一个提供商', url: 'https://other.test/v1', enabled: true, key: 'other-secret',
  models: [{ id: 'second-chat', name: '第二个 Chat', model: 'chat', context: 1_048_576, maxTokens: 131072,
    input: ['text'], levels: [{ level: 'high', value: 'high' }], defaultLevel: 'high' }] };

test('imports both legacy connections and routes duplicate upstream model names by stable ID', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-catalog-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'agent-connections.json');
  await writeFile(file, JSON.stringify({ 'pi-local': { model: 'local-chat', url: 'http://127.0.0.1:8123/v1', key: 'old-secret',
    context: 16384, protocol: 'vllm', effort: 'low' } }));
  const config = readConfig({ ...base, GAMESPARKER_DATA_DIR: directory });
  const settings = new AgentSettings(config);
  await settings.load();
  const first = settings.builtinCatalog();
  assert.deepEqual(first.providers.map(p => [p.id, p.models[0].model, p.hasKey]), [['pi', 'chat', true], ['pi-local', 'local-chat', true]]);
  assert(!JSON.stringify(first).includes('old-secret'));
  const imported = first.providers[1].models[0];
  assert.deepEqual(imported.levels, [{ level: 'off', value: null }, { level: 'low', value: 'low' },
    { level: 'medium', value: 'medium' }, { level: 'high', value: 'high' }]);
  assert.equal(imported.defaultLevel, 'low');
  assert(!('protocol' in imported));
  const added = await settings.changeBuiltin({ ...first, providers: [...first.providers, upstream] });
  assert(!(await readFile(file, 'utf8')).includes('vllm'));
  assert(!builtinCatalogSchema.safeParse({ ...added, providers: [{ ...upstream, models: [{ ...imported, protocol: 'vllm' }] }] }).success);
  assert.equal(added.providers.length, 3);
  assert.equal(settings.model('pi', 'pi')?.key, 'from-environment');
  assert.equal(settings.model('pi', 'pi-local')?.key, 'old-secret');
  assert.equal(settings.model('pi', 'pi-local')?.maxReferences, 1);
  assert.equal(settings.model('pi-local')?.model, 'local-chat');
  assert.equal(settings.model('pi', 'second-chat')?.model, 'chat');
  assert.equal(settings.model('pi', 'second-chat')?.maxTokens, 131072);
  assert.deepEqual(settings.model('pi', 'second-chat')?.input, ['text']);
  assert(!JSON.stringify(added).includes('other-secret'));
  assert(!(await readFile(file, 'utf8')).includes('from-environment'));
  assert.equal(settings.builtinCredentials({ url: upstream.url, providerId: 'other' }).key, 'other-secret');
  assert.equal(settings.builtinCredentials({ url: 'https://other.test/v2', providerId: 'other' }).key, undefined);
  assert.equal(settings.builtinCredentials({ url: upstream.url, providerId: 'pi' }).key, undefined);
  const moved = await settings.changeBuiltin({ ...added, providers: added.providers.map(p => p.id === 'other' ? { ...p, url: 'https://moved.test/v1' } : p) });
  assert.equal(moved.providers[2].hasKey, false);
  assert.equal(settings.model('pi', 'second-chat')?.key, undefined);
  const disabled = await settings.changeBuiltin({ ...moved, enabled: false });
  assert.deepEqual(settings.builtinModels(), []);
  assert.equal(settings.model('pi-local'), null);
  await settings.changeBuiltin({ ...disabled, enabled: true, providers: disabled.providers.filter(p => p.id !== 'pi-local') });
  const reloaded = new AgentSettings(config);
  await reloaded.load();
  assert.equal(reloaded.model('pi', 'pi-local'), null);
  assert.equal(reloaded.model('pi-local'), null);
  assert(!(await readFile(file, 'utf8')).includes('old-secret'));
  assert.deepEqual(reloaded.builtinModels().map(entry => entry.id), ['pi', 'second-chat']);
});

test('catalog revisions reject competing edits from separate host connections', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-catalog-race-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({ ...base, GAMESPARKER_DATA_DIR: directory });
  const a = new AgentSettings(config), b = new AgentSettings(config);
  const original = a.builtinCatalog();
  const input = { ...original, providers: [upstream] };
  const writes = await Promise.allSettled([a.changeBuiltin(input), b.changeBuiltin({ ...input, enabled: false })]);
  assert.equal(writes.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = writes.find(result => result.status === 'rejected');
  assert.equal(rejected?.reason.statusCode, 409);
  await Promise.all([a.load(), b.load()]);
  assert.deepEqual(a.builtinCatalog(), b.builtinCatalog());
  assert.notEqual(a.builtinCatalog().revision, original.revision);
});

test('local-only hosts restrict discovery, saved models and runtime while retaining hidden remote configurations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-catalog-policy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = { ...base, GAMESPARKER_DATA_DIR: directory };
  const regular = new AgentSettings(readConfig(config));
  const initial = regular.builtinCatalog();
  await regular.changeBuiltin({ ...initial, providers: [...initial.providers, upstream] });
  const restricted = new AgentSettings(readConfig({ ...config, GAMESPARKER_LOCAL_ONLY: 'true' }));
  await restricted.load();
  const allowed = restricted.builtinCatalog();
  assert.deepEqual(allowed.providers.map(p => p.id), ['pi-local']);
  assert.equal(restricted.model('pi', 'second-chat'), null);
  assert.throws(() => restricted.builtinCredentials({ providerId: 'other', url: upstream.url }), /127.0.0.1/);
  await assert.rejects(restricted.changeBuiltin({ ...allowed, providers: [upstream] }), /127.0.0.1/);
  await restricted.changeBuiltin({ ...allowed, providers: allowed.providers.map(p => ({ ...p, name: 'DGX 本地' })) });
  await regular.load();
  assert.equal(regular.model('pi', 'second-chat')?.key, 'other-secret');
  assert.equal(regular.builtinCatalog().providers.find(p => p.id === 'pi-local')?.name, 'DGX 本地');
  const duplicate = { ...upstream, id: 'duplicate' };
  assert.equal(builtinCatalogSchema.safeParse({ ...allowed, providers: [upstream, duplicate] }).success, false);

  // A host can first open a legacy settings file while its local-only policy is active.
  const saved = { pi: { url: upstream.url, model: 'legacy-chat', key: 'saved-legacy-key', context: 16384, protocol: 'default', effort: 'off' } };
  await writeFile(join(directory, 'agent-connections.json'), JSON.stringify(saved));
  await restricted.load();
  assert(!restricted.builtinCatalog().providers.some(p => p.id === 'pi'));
  await restricted.changeBuiltin(restricted.builtinCatalog());
  await regular.load();
  assert.equal(regular.model('pi', 'pi')?.key, 'saved-legacy-key');
});
