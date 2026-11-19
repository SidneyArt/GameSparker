import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { AgentStage } from './agent-stage.ts';

const stage = await AgentStage.load(process.argv[2]);
const server = new McpServer({ name: 'gamesparker', version: '1.0.0' });
const size = z.number().int().min(1).max(2048);
const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

server.registerTool('get_asset_version', {
  description: 'Read the pinned game asset metadata and version comments. Only reference IDs from the current message are authorized.',
  inputSchema: { versionId: z.uuid() },
}, ({ versionId }) => {
  const { version, comments, name } = stage.lookup(versionId);
  return output({ name, width: version.width, height: version.height, sha256: version.sha256, ordinal: version.ordinal, comments });
});
server.registerTool('run_action', {
  description: 'Resize a reference to an exact PNG canvas using nearest-neighbour sampling. Width and height include the transparent padding.',
  inputSchema: { versionId: z.uuid(), width: size, height: size, padding: z.number().int().min(0).max(256) },
}, async input => output(await stage.resize(input.versionId, input.width, input.height, input.padding)));
server.registerTool('validate_candidate', {
  description: 'Check the staged PNG against the requested output specification. The first check fixes the target for this turn.',
  inputSchema: { width: size, height: size, requireTransparent: z.boolean(), padding: z.number().int().min(0).max(256).optional() },
}, async input => output(await stage.validate(input.width, input.height, input.requireTransparent, input.padding)));

if (process.argv[3] === '--image-generation') {
  server.registerTool('generate_image', {
    description: 'Request a new game image or redraw for the current turn. Optionally use one authorized image as reference. In the brief include the requested visual changes, canvas, sprite frames and transparency. GameSparker generates, checks and displays the image after this turn.',
    inputSchema: { brief: z.string().trim().min(1).max(4000), versionId: z.uuid().optional() },
  }, async input => {
    await stage.requestImage(input);
    return output({ status: 'queued', referenceVersion: input.versionId });
  });
}

await server.connect(new StdioServerTransport());
