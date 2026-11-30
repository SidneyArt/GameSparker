import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TurnSink, workspaceTools } from './agent-tools.ts';
import { AppError } from './config.ts';
import type { TurnMeasurements } from './agent-metrics.ts';

export const workspaceMcpName = 'gamesparker';

export async function startAcpTools(tools: ReturnType<typeof workspaceTools>, signal: AbortSignal, sink: TurnSink, timing: TurnMeasurements) {
  const [{ Server }, { StreamableHTTPServerTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/index.js'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
    import('@modelcontextprotocol/sdk/types.js'),
  ]);
  signal.throwIfAborted();
  const path = '/' + randomUUID();
  let authority = '';
  const http = createServer((request, response) => {
    if (request.url !== path || request.headers.host !== authority || request.headers.origin) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    // Each request is stateless. The loopback address expires with the current turn.
    const server = new Server({ name: workspaceMcpName, version: '1.0.0' }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: { ...tool.schema, type: 'object' },
        _meta: { 'anthropic/alwaysLoad': true } })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const tool = tools.find(item => item.name === params.name);
      if (!tool || signal.aborted) return { isError: true, content: [{ type: 'text', text: '当前任务无法调用该工具。' }] };
      const id = randomUUID();
      timing.beginTool(id);
      sink.tool({ name: tool.name, phase: 'started' });
      try {
        const { value, action, image } = await tool.execute(params.arguments ?? {});
        signal.throwIfAborted();
        const text = JSON.stringify(value) ?? '';
        sink.tool({ name: tool.name, phase: 'finished', detail: text.slice(0, 1800), action });
        return { content: [{ type: 'text', text }, ...(image ? [{ type: 'image' as const, ...image }] : [])] };
      } catch (cause) {
        const text = cause instanceof AppError ? cause.message : '工作区工具执行失败。';
        sink.tool({ name: tool.name, phase: 'finished', detail: text });
        return { isError: true, content: [{ type: 'text', text }] };
      } finally { timing.endTool(id); }
    });
    response.once('close', () => { void server.close(); });
    void server.connect(transport).then(() => transport.handleRequest(request, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', () => {
      authority = `127.0.0.1:${(http.address() as AddressInfo).port}`;
      http.off('error', reject);
      resolve();
    });
  });
  return {
    config: { name: workspaceMcpName, type: 'http', url: `http://${authority}${path}`, headers: [] },
    close() { http.close(); http.closeAllConnections(); },
  };
}
