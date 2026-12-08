import { obj, str, id, bool, list, num, one, type JsonSchema } from '../core/commands/schema';
import { registry } from '../core/commands/registry';
import { timeInput } from '../core/commands/time-input';
import { querySchemas, rangeSchema } from '../core/query/snapshot';
import type { Invocation, SessionEvent } from '../core/session/session';
import type { ErrorCode } from '../core/session/origin';

const selection = {
  trackId: id,
  regionId: id,
  regionIds: list(id, 5000, 0),
  noteIds: list(id, 5000, 0),
  audioClipId: id,
  audioClipIds: list(id, 5000, 0),
  focus: one('piano', 'arrangement'),
};
const render = {
  range: rangeSchema,
  tracks: list(id, 64),
  soloTracks: list(id, 64),
  engine: one('minecraft', 'soundfont'),
  format: one('wav', 'ogg', 'mp3'),
  sampleRate: one(22050, 44100, 48000, 96000),
  name: str(100),
};
export const actionSchemas: Record<string, JsonSchema> = {
  'history.undo': obj({}),
  'history.redo': obj({}),
  'selection.set': obj({}, selection),
  'view.reveal': obj({}, selection),
  'transport.play': obj({}),
  'transport.stop': obj({}),
  'transport.seek': obj({ at: timeInput }),
  'transport.audition': obj({ range: rangeSchema }),
  'project.save': obj({}),
  'project.saveAs': obj({ name: str(100) }),
  'export.nbs': obj({ name: str(100) }),
  'export.midi': obj({ name: str(100) }),
  'render.pianoRollImage': obj({ trackId: id, range: rangeSchema }, { name: str(100) }),
  'render.audio': obj({}, render),
  'render.stems': obj({}, render),
};
const queryTitles: Record<string, string> = {
  'query.summary': '读取工程 PPQ、速度和拍号图，以及各片段在时间线上的起点和源偏移。',
  'query.pattern': '按片段源内起音位置查询原始音符。用返回的 id 和 tick 编辑同一片段源。',
  'query.notes': '按工程时间线查询播放落点，range 含起点、不含终点。用 local.tick 写回片段源，absolute.tick 是该次播放的位置。循环可能多次返回同一源音符 ID。',
  'query.gameTicks': '只读。指定 targetTps，按工程速度图把编曲音符的绝对起音投影到最近的游戏刻，半刻取较晚一刻。range 使用工程时间，含起点、不含终点。collisionsOnly 可只看不同起音落到同一游戏刻的音符。编辑音符使用源内 MIDI tick。',
  'query.track': '查询轨道的片段与音符。音符的 local.tick 是源内起音，absolute.tick 是工程播放位置。',
};
export const catalog = () => [
  ...registry.list().map((c) => ({ ...c, kind: 'edit' })),
  ...Object.entries(querySchemas).map(([id, args]) => ({ id, title: queryTitles[id] ?? id, args, kind: 'query' })),
  ...Object.entries(actionSchemas).map(([id, args]) => ({ id, title: id, args, kind: 'action' })),
];
export interface Params {
  sessionId?: string;
  baseRevision?: number;
  cmd?: string;
  args?: unknown;
  commands?: Invocation[];
  label?: string;
  dryRun?: boolean;
}
export interface Request {
  jsonrpc: '2.0';
  id: string | number;
  method: 'query' | 'execute' | 'transact' | 'subscribe';
  params: Params;
}
export interface Reply {
  jsonrpc: '2.0';
  id: string | number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data: { code: ErrorCode; revision?: number; sessionId?: string } };
}
export interface AgentRequestContext {
  ticket: string;
  clientId: string;
  startedAt: number;
}
export interface BridgeActivity {
  context: AgentRequestContext;
  request: Request;
  finishedAt: number;
  reply: Reply;
}
export interface BankInfo {
  id: string;
  name: string;
  sha256: string;
}
export interface AgentState {
  enabled: boolean;
  clients: number;
  controlled: boolean;
  reclaimed?: boolean;
  outputDirectory?: string;
  lastActivity?: string;
  renderSeconds: number;
}
export interface AgentDesktop {
  status(): Promise<AgentState>;
  bindProject(sessionId: string, projectId: string, filePath?: string): Promise<AgentState>;
  enable(on: boolean): Promise<AgentState>;
  revoke(): Promise<AgentState>;
  chooseOutput(): Promise<AgentState>;
  setRenderLimit(seconds: number): Promise<AgentState>;
  onStatus(cb: (state: AgentState) => void): () => void;
  onRequest(cb: (ticket: string, request: Request, context: AgentRequestContext) => void): () => void;
  onActivity(cb: (activity: BridgeActivity) => void): () => void;
  claim(ticket: string, sessionId: string): Promise<boolean>;
  reply(ticket: string, reply: Reply): Promise<boolean>;
  changed(event: SessionEvent): void;
  output(
    ticket: string,
    currentPath: string | undefined,
    name: string,
    bytes: Uint8Array,
  ): Promise<{ path: string; uri?: string; mimeType?: string }>;
  banks(): Promise<BankInfo[]>;
  addBank(source: 'file' | 'system' | 'default'): Promise<BankInfo | null>;
  bank(id: string): Promise<Uint8Array>;
}
export const versionFields = { sessionId: id, baseRevision: num(0, Number.MAX_SAFE_INTEGER, true) };
