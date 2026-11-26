import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AcpRuntime } from '../server/acp-runtime.ts';

test('ACP resumes a session without replaying its output and exposes only the current turn tools', async t => {
  for (const [runner, variable] of [
    ['claude', 'GAMESPARKER_CLAUDE_ACP_BIN'],
    ['antigravity', 'GAMESPARKER_AGY_BIN'],
    ['codebuddy', 'GAMESPARKER_CODEBUDDY_BIN'],
  ] as const) await t.test(runner, () => checkConversation(runner, variable));
});

async function checkConversation(runner: 'claude' | 'antigravity' | 'codebuddy', variable: string) {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-acp-'));
  const program = join(root, 'agent.mjs');
  const previous = process.env[variable];
  process.env[variable] = program;
  try {
    await writeFile(program, `
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
const antigravity = ${runner === 'antigravity'};
const codebuddy = ${runner === 'codebuddy'};
assert.deepEqual(process.argv.slice(2), antigravity ? ['acp', '--process-per-session'] : codebuddy ? ['--acp'] : []);
let sessionArgs;
const sessionId = 'native-session';
const models = { type:'select', id:'model', category:'model', currentValue:'a', options:[{ value:'a', name:'Model A' },{ value:'b', name:'Model B' }] };
const effort = { type:'select', id:'reasoning_effort', currentValue:'low', options:[{value:'low',name:'Low'},{value:'high',name:'High'}] };
let model, reasoning, resumed, permission;
const send = packet => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...packet}) + '\\n');
const update = text => send({method:'session/update', params:{sessionId, update:{
  sessionUpdate:'agent_message_chunk',content:{type:'text',text},
}}});
const response = (id,result)=>send({id,result});
const input = createInterface({input:process.stdin});
input.on('line', async line => {
 const message = JSON.parse(line);
 const {id,method,params} = message;
 if (!method && typeof id === 'string') { permission?.(message.result); return; }
 switch (method) {
   case 'initialize':
     assert.equal(message.jsonrpc,'2.0');
     response(id,{protocolVersion:1,agentInfo:{version:'0.9'},agentCapabilities:{mcpCapabilities:{http:true},
       promptCapabilities:{image:true},loadSession:!antigravity,
       ...(antigravity && {sessionCapabilities:{resume:{}}})}});
     break;
   case 'session/new':
   case 'session/load':
   case 'session/resume':
     sessionArgs=params;
     resumed=method!=='session/new';
     if (resumed) {
       assert.equal(method, antigravity ? 'session/resume' : 'session/load');
       assert.equal(params.sessionId, sessionId);
       if (!antigravity) update('old history');
     }
     response(id,{sessionId,configOptions:[models,effort]});
     break;
   case 'session/set_config_option':
     if(params.configId==='model') model=params.value;
     if(params.configId==='reasoning_effort') reasoning=params.value;
     response(id,{configOptions:[{...models,currentValue:model??'a'},{...effort,currentValue:reasoning??'low'}]});
     break;
   case 'session/prompt': {
     if ((antigravity || codebuddy) && params.prompt[0].text === 'Reply with OK. Do not use tools.') {
       assert.deepEqual(sessionArgs.mcpServers, []);
       update('OK');
       response(id,{stopReason:'end_turn'});
       break;
     }
     assert.equal(model,'b');
     assert.equal(reasoning,'high');
     assert(params.prompt[0].text.endsWith(resumed ? 'only the new request' : 'complete context'));
     assert.equal(params.prompt[1].mimeType,'image/png');
     const server=sessionArgs.mcpServers[0].url;
     const headers={'content-type':'application/json',accept:'application/json, text/event-stream'};
     const mcp = async (method,params={}) => {
       const reply=await fetch(server,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
       assert.equal(reply.status,200);
       return (await reply.json()).result;
     };
     assert.equal((await fetch(server+'/invalid',{method:'POST'})).status,404);
     const list=await mcp('tools/list');
     assert.deepEqual(list.tools.map(tool=>tool.name),['find_assets']);
     const permissionFor = (name,title=name) => new Promise(resolve => {
       permission=resolve;
       send({id:'permission',method:'session/request_permission',params:{sessionId,toolCall:{name,title},
         options:[{optionId:'yes',kind:'allow_once'},{optionId:'no',kind:'reject_once'}]}});
     });
     assert.equal((await permissionFor('Bash','mcp__gamesparker__find_assets')).outcome.optionId,'no');
     assert.equal((await permissionFor('mcp__gamesparker__find_assets')).outcome.optionId,'yes');
     const result=await mcp('tools/call',{name:'find_assets',arguments:{}});
     assert.equal(result.content[0].text,'"asset found"');
     update(resumed ? 'new reply' : 'first reply');
     response(id,{stopReason:'end_turn',usage:{inputTokens:8,cacheReadInputTokens:5,outputTokens:2}});
     break;
   }
 }
});
`);
    const runtime = new AcpRuntime(root);
    const state = await runtime.probe(runner);
    assert(state.available, state.detail);
    assert.deepEqual(state.models?.map(model => model.id), ['a', 'b']);
    if (runner !== 'claude') assert.equal((await runtime.probe(runner, true)).detail, '已收到模型回复。');
    const output: string[] = [];
    let calls = 0;
    const run = (sessionId?: string) => runtime.run(runner, {
      conversationId, sessionId, model: 'b', effort: 'high', instructions: 'Use project tools.',
      text: 'complete context', resumeText: 'only the new request', signal: AbortSignal.timeout(10_000),
      images: async () => [{ data: 'AAAA', mimeType: 'image/png' }],
      sink: { text(value) { output.push(value); }, tool() {} },
      tools: [{ name: 'find_assets', label: 'Find assets', description: 'Search the project',
        schema: { type: 'object', additionalProperties: false },
        async execute() { calls++; return { value: 'asset found' }; } }],
    });
    const conversationId = randomUUID();
    const first = await run();
    const next = await run(first.sessionId);
    assert.equal(next.sessionId, first.sessionId);
    assert.equal(next.model, 'Model B');
    assert.deepEqual(output, ['first reply', 'new reply']);
    assert.equal(calls, 2);
    assert.deepEqual(next.metrics?.tokens, { uncachedInput: 3, cachedInput: 5, output: 2 });
  } finally {
    if (previous === undefined) delete process.env[variable];
    else process.env[variable] = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
