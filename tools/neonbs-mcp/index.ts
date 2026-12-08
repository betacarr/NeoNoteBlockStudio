import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { catalog, versionFields, type Params } from '../../src/agent/protocol';
import { BridgeClient } from './bridge';
import { agentGuide, guideUri } from '../../src/agent/guide';
import { EditError } from '../../src/core/session/origin';

const server = new Server(
  { name: 'neonbs', version: '0.1.0' },
  { instructions: agentGuide, capabilities: { tools: {}, resources: { subscribe: true, listChanged: true } } },
);
const at = process.argv.indexOf('--profile'),
  summary = 'neonbs://project/summary',
  subscriptions = new Set<string>();
const resources = new Map<string, { sessionId: string; name: string; mimeType: string }>();
const client = new BridgeClient(at < 0 ? process.env.NEONBS_PROFILE : process.argv[at + 1], (e) => {
  if (e.kind === 'replace') {
    resources.clear();
    void server.sendResourceListChanged().catch(() => {});
  }
  if (subscriptions.has(summary))
    void server
      .sendResourceUpdated({
        uri: summary,
        _meta: { revision: e.revision, sessionId: e.sessionId, label: e.label, origin: e.origin },
      })
      .catch(() => {});
});
const all = catalog(),
  commands = new Map(all.map((c) => ['neonbs_' + c.id.replaceAll('.', '_'), c]));
const object = (properties: Record<string, object>, required: string[] = []) => ({
  type: 'object' as const,
  properties,
  required,
  additionalProperties: false,
});
const editIds = all.filter((c) => c.kind === 'edit').map((c) => c.id),
  callSchema = object({ cmd: { type: 'string', enum: editIds }, args: { type: 'object' } }, ['cmd', 'args']);
const longRenderAdvice = '本机有 FFmpeg 时，审听较长片段优先使用 mp3 或 ogg。内联资源最多 16 MiB，超过时可缩短片段或直接读取结果中的本地文件路径。';
const tools: Tool[] = [
  {
    name: 'neonbs_execute',
    description: '执行一条命令。使用 query.summary 返回的 sessionId 和 revision。' + longRenderAdvice,
    inputSchema: object(
      {
        ...versionFields,
        cmd: { type: 'string', enum: all.filter((c) => c.kind !== 'query').map((c) => c.id) },
        args: { type: 'object' },
        dryRun: { type: 'boolean' },
      },
      ['sessionId', 'baseRevision', 'cmd', 'args'],
    ),
  },
  {
    name: 'neonbs_transact',
    description: '一笔可撤销事务，支持原子验证与 dryRun。',
    inputSchema: object(
      {
        ...versionFields,
        label: { type: 'string', maxLength: 200 },
        commands: { type: 'array', minItems: 1, maxItems: 64, items: callSchema },
        dryRun: { type: 'boolean' },
      },
      ['sessionId', 'baseRevision', 'commands'],
    ),
  },
  ...[...commands].map(([name, c]) => ({
    name,
    description: c.id === 'render.audio' || c.id === 'render.stems' ? c.title + '。' + longRenderAdvice : c.title,
    ...(c.kind === 'query' ? { annotations: { readOnlyHint: true } } : {}),
    inputSchema: object({ ...c.args.properties, ...(c.kind === 'query' ? {} : versionFields) }, [
      ...(c.args.required ?? []),
      ...(c.kind === 'query' ? [] : ['sessionId', 'baseRevision']),
    ]),
  })),
];
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const args = params.arguments ?? {},
      c = commands.get(params.name);
    let result: Record<string, unknown>;
    if (c) {
      const { sessionId, baseRevision, ...input } = args;
      result = await client.request(c.kind === 'query' ? 'query' : 'execute', {
        sessionId: sessionId as string | undefined,
        baseRevision: baseRevision as number | undefined,
        cmd: c.id,
        args: input,
      });
    } else if (params.name === 'neonbs_execute' || params.name === 'neonbs_transact')
      result = await client.request(params.name === 'neonbs_execute' ? 'execute' : 'transact', args as Params);
    else throw new EditError('NOT_FOUND', '未知工具');
    const content: (
      { type: 'text'; text: string } | { type: 'resource_link'; uri: string; name: string; mimeType: string }
    )[] = [{ type: 'text', text: JSON.stringify(result) }];
    const collect = (item: unknown) => {
      if (Array.isArray(item)) {
        item.forEach(collect);
        return;
      }
      if (!item || typeof item !== 'object') return;
      const row = item as Record<string, unknown>;
      if (typeof row.uri === 'string' && row.uri.startsWith('neonbs://renders/')) {
        const name = String(row.path ?? 'Render'),
          mimeType = String(row.mimeType ?? 'audio/wav');
        resources.set(row.uri, { sessionId: String(result.sessionId), name, mimeType });
        content.push({ type: 'resource_link', uri: row.uri, name, mimeType });
      }
      if (Array.isArray(row.stems)) row.stems.forEach(collect);
    };
    collect(result.results);
    if (content.length > 1) await server.sendResourceListChanged();
    return { content, structuredContent: result };
  } catch (e) {
    const error = {
      ok: false,
      code: e instanceof EditError ? e.code : 'UNAVAILABLE',
      message: e instanceof Error ? e.message : String(e),
      ...Object(e).details,
    };
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(error) }], structuredContent: error };
  }
});
server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    { uri: guideUri, name: 'Agent 操作说明', mimeType: 'text/plain' },
    { uri: summary, name: '当前工程', mimeType: 'application/json' },
    ...[...resources].map(([uri, r]) => ({ uri, name: r.name, mimeType: r.mimeType })),
  ],
}));
server.setRequestHandler(ReadResourceRequestSchema, async ({ params: { uri } }) => {
  if (uri === guideUri) return { contents: [{ uri, mimeType: 'text/plain', text: agentGuide }] };
  if (uri === summary) {
    const r = await client.request('query', { cmd: 'query.summary' });
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(r.data) }] };
  }
  const item = resources.get(uri);
  if (!item) throw Error('未知资源');
  const r = await client.request('query', { cmd: 'render.read', sessionId: item.sessionId, args: { uri } });
  return { contents: [{ uri, mimeType: item.mimeType, blob: String(r.data) }] };
});
server.setRequestHandler(SubscribeRequestSchema, async ({ params: { uri } }) => {
  if (uri !== summary) throw Error('未知资源');
  await client.request('query', { cmd: 'project.getInfo' });
  subscriptions.add(uri);
  return {};
});
server.setRequestHandler(UnsubscribeRequestSchema, async ({ params: { uri } }) => {
  subscriptions.delete(uri);
  return {};
});
server.onclose = () => client.close();
await server.connect(new StdioServerTransport());
