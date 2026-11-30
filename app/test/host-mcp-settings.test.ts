import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentSettings } from '../server/agent-settings.ts';
import { readConfig } from '../server/config.ts';
import { hostModelSettings } from '../server/host-model-settings.ts';

const testConfig = { DATABASE_URL: 'postgresql://localhost/test' };

test('host MCP servers support CRUD, toggling, validation, and disk persistence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-host-mcp-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({ ...testConfig, GAMESPARKER_DATA_DIR: directory });
  const settings = new AgentSettings(config);
  const runtime = {} as Parameters<typeof hostModelSettings>[1];

  assert.deepEqual(await hostModelSettings(settings, runtime, 'GET', '/mcp'), []);

  const afterGodot = await hostModelSettings(settings, runtime, 'POST', '/mcp', {
    name: 'Godot MCP',
    description: 'Connect to Godot editor',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'godot-mcp'],
  }) as { id: string; name: string; enabled: boolean; transport: string; command?: string; args?: string[] }[];
  assert.equal(afterGodot.length, 1);
  assert.equal(afterGodot[0].name, 'Godot MCP');
  assert.equal(afterGodot[0].enabled, true);
  assert.deepEqual(afterGodot[0].args, ['-y', 'godot-mcp']);

  const afterUnity = await hostModelSettings(settings, runtime, 'POST', '/mcp', {
    name: 'Unity MCP',
    transport: 'http',
    url: 'http://127.0.0.1:8080/mcp',
    headers: { Authorization: 'Bearer demo-token' },
  }) as { id: string; name: string; enabled: boolean; transport: string; url?: string }[];
  assert.equal(afterUnity.length, 2);
  assert.equal(afterUnity[1].url, 'http://127.0.0.1:8080/mcp');

  // Reserved built-in name and duplicates are rejected
  await assert.rejects(hostModelSettings(settings, runtime, 'POST', '/mcp', {
    name: 'gamesparker',
    transport: 'stdio',
    command: 'node',
  }));
  await assert.rejects(hostModelSettings(settings, runtime, 'POST', '/mcp', {
    name: 'godot mcp',
    transport: 'stdio',
    command: 'npx',
  }), { statusCode: 409 });

  // Toggle enabled state
  const toggled = await hostModelSettings(settings, runtime, 'PUT', '/mcp', {
    id: afterGodot[0].id,
    enabled: false,
  }) as { id: string; enabled: boolean }[];
  assert.equal(toggled.find(item => item.id === afterGodot[0].id)?.enabled, false);
  assert.equal(settings.enabledMcpServers().length, 1);
  assert.equal(settings.enabledMcpServers()[0].name, 'Unity MCP');

  // Edit existing entry
  const edited = await hostModelSettings(settings, runtime, 'PUT', '/mcp', {
    id: afterUnity[1].id,
    name: 'Unity Editor MCP',
    transport: 'http',
    url: 'http://127.0.0.1:8081/mcp',
  }) as { id: string; name: string; url?: string; enabled: boolean }[];
  assert.equal(edited.find(item => item.id === afterUnity[1].id)?.name, 'Unity Editor MCP');
  assert.equal(edited.find(item => item.id === afterUnity[1].id)?.url, 'http://127.0.0.1:8081/mcp');

  // Reload from disk in a fresh AgentSettings instance
  const reloaded = new AgentSettings(config);
  await reloaded.load();
  assert.equal(reloaded.mcpServers().length, 2);
  assert.equal(reloaded.enabledMcpServers().length, 1);
  assert.equal(reloaded.enabledMcpServers()[0].name, 'Unity Editor MCP');

  // Delete entry
  const remaining = await hostModelSettings(settings, runtime, 'DELETE', '/mcp', {
    id: afterGodot[0].id,
  }) as { id: string }[];
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, afterUnity[1].id);
});
