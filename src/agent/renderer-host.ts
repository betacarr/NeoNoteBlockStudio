import { catalog, actionSchemas, type Request, type Reply } from './protocol';
import { query, querySchemas } from '../core/query/snapshot';
import { requireEdit, EditError } from '../core/session/origin';
import { validateArgs } from '../core/commands/schema';
import { registry } from '../core/commands/registry';
import type { EditOptions, ProjectSession } from '../core/session/session';
import type { EditorSelection } from '../core/editor-selection';

export interface HostUI {
  selection(): EditorSelection;
  busy(): boolean;
  action(name: string, args: unknown): Promise<unknown>;
}
export async function dispatch(
  session: ProjectSession,
  request: Request,
  ui?: HostUI,
  observeBatch?: EditOptions['observeBatch'],
): Promise<Reply> {
  const { id, method } = request;
  try {
    requireEdit(
      request.jsonrpc === '2.0' && typeof request.params === 'object' && request.params,
      'VALIDATION_FAILED',
      '无效的请求',
    );
    const a = request.params,
      name = a.cmd ?? '',
      args = a.args ?? {};
    const readSession = session.sessionId,
      readRevision = session.revision;
    if (a.sessionId !== undefined) requireEdit(a.sessionId === session.sessionId, 'SESSION_CHANGED', '请读取新的工程会话');
    if (ui) session.selection = ui.selection();
    let body: Record<string, unknown>;
    const opts = { origin: 'agent' as const, sessionId: a.sessionId, baseRevision: a.baseRevision };
    if (method === 'query') {
      requireEdit(name === 'commands.list' || Object.hasOwn(querySchemas, name), 'NOT_FOUND', '未知查询 ' + name);
      let data: unknown;
      if (name === 'commands.list') data = catalog();
      else if (name === 'query.soundfonts' || name === 'query.presets') {
        validateArgs(querySchemas[name], args);
        requireEdit(ui, 'UNAVAILABLE', '需要桌面音色库');
        data = await ui.action(name, args);
      } else if (name === 'analysis.report' && ui) {
        const report = query(session, name, args);
        data = { ...report, ...((await ui.action(name, args)) as object) };
      } else data = query(session, name, args);
      requireEdit(session.sessionId === readSession, 'SESSION_CHANGED', '工程已切换');
      requireEdit(session.revision === readRevision, 'REVISION_CONFLICT', '查询期间工程已变更');
      body = { data };
    } else {
      requireEdit(method === 'execute' || method === 'transact', 'VALIDATION_FAILED', '未知方法');
      requireEdit(!ui?.busy(), 'BUSY_USER_GESTURE', '用户正在编辑，请稍后重试');
      session.guard(opts);
      if (method === 'execute' && Object.hasOwn(actionSchemas, name)) {
        validateArgs(actionSchemas[name], args);
        requireEdit(!a.dryRun, 'VALIDATION_FAILED', '外部操作不支持 dryRun');
        if (name === 'history.undo' || name === 'history.redo') {
          const direction = name === 'history.undo' ? 'undo' : 'redo';
          const entry = session.step(direction, session.selection, 'agent');
          requireEdit(entry, 'NOT_FOUND', '没有可用的历史条目');
          body = { results: [{ label: entry.label }] };
        } else {
          requireEdit(ui, 'UNAVAILABLE', '需要正在运行的编辑器');
          body = { results: [await ui.action(name, args)] };
        }
      } else {
        const label = a.label ?? (method === 'execute' ? registry.get(name).title : '批量编辑');
        requireEdit(
          typeof label === 'string' && label.length > 0 && label.length <= 200,
          'VALIDATION_FAILED',
          '事务名称无效',
        );
        requireEdit(a.dryRun === undefined || typeof a.dryRun === 'boolean', 'VALIDATION_FAILED', 'dryRun 必须是布尔值');
        body = session.batch(method === 'execute' ? [{ cmd: name, args }] : a.commands!, {
          ...opts,
          label,
          dryRun: a.dryRun,
          observeBatch,
        });
      }
    }
    return {
      jsonrpc: '2.0',
      id,
      result: { ok: true, sessionId: session.sessionId, revision: session.revision, results: [], warnings: [], ...body },
    };
  } catch (error) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32000,
        message: error instanceof Error ? error.message : String(error),
        data: {
          code: error instanceof EditError ? error.code : 'VALIDATION_FAILED',
          sessionId: session.sessionId,
          revision: session.revision,
        },
      },
    };
  }
}
