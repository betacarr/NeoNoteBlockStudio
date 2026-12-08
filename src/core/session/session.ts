import { commitProjectEdit, stepEditHistory, type HistoryEntry } from '../edit-history';
import { normalizeEditorSelection, type EditorSelection } from '../editor-selection';
import { uid, validateProject } from '../project';
import type { Project } from '../types';
import { expansionError } from '../expansion';
import { idAllocator } from './identity';
import { registry } from '../commands/registry';
import type { CommandResult } from '../commands/command';
import { EditError, requireEdit, type Origin } from './origin';

export interface SessionEvent {
  sessionId: string;
  revision: number;
  label: string;
  origin: Origin;
  kind: 'edit' | 'undo' | 'redo' | 'replace';
}
export interface EditOptions {
  origin: Origin;
  label: string;
  baseRevision?: number;
  sessionId?: string;
  dryRun?: boolean;
  observeBatch?: (trace: BatchTrace) => void;
}
export type BatchTrace =
  | { project: Project; results: readonly CommandResult[] }
  | { failedStep?: number; results: readonly CommandResult[] };
export interface Invocation {
  cmd: string;
  args: unknown;
}
const emptySelection = (p: Project): EditorSelection => ({
  trackId: p.regions[0]?.trackId ?? p.tracks[0]?.id,
  regionId: p.regions[0]?.id,
  noteIds: [],
  focus: 'piano',
});
function validateNoteBudget(previous: Project, next: Project) {
  if (previous.patterns === next.patterns) return;
  const oldPatterns = new Map(previous.patterns.map((pattern) => [pattern.id, pattern]));
  let touched = 0;
  for (const pattern of next.patterns) {
    const prior = oldPatterns.get(pattern.id);
    oldPatterns.delete(pattern.id);
    if (!prior) touched += pattern.notes.length;
    else if (prior.notes !== pattern.notes) {
      const original = new Map(prior.notes.map((note) => [note.id, note]));
      for (const note of pattern.notes) {
        if (original.get(note.id) !== note) touched++;
        original.delete(note.id);
      }
      touched += original.size;
    }
  }
  for (const removed of oldPatterns.values()) touched += removed.notes.length;
  requireEdit(touched <= 5000, 'LIMIT_EXCEEDED', '每笔事务最多处理 5000 个音符，请分批执行');
}
export class ProjectSession {
  project: Project;
  revision = 0;
  sessionId = uid();
  gesture = false;
  selection: EditorSelection;
  readonly history = { current: [] as HistoryEntry[] };
  readonly future = { current: [] as HistoryEntry[] };
  private listeners = new Set<(event: SessionEvent) => void>();
  constructor(project: Project) {
    this.project = project;
    this.selection = emptySelection(project);
  }
  getSnapshot = () => this.project;
  subscribe = (listener: (event: SessionEvent) => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(label: string, origin: Origin, kind: SessionEvent['kind']) {
    const e = { sessionId: this.sessionId, revision: ++this.revision, label, origin, kind };
    for (const listener of this.listeners) listener(e);
  }
  guard(opts: Pick<EditOptions, 'origin' | 'sessionId' | 'baseRevision'>) {
    if (opts.origin !== 'agent') return;
    requireEdit(opts.sessionId === this.sessionId, 'SESSION_CHANGED', '请重新读取当前工程');
    requireEdit(opts.baseRevision === this.revision, 'REVISION_CONFLICT', '工程已有更新，请重新查询');
    requireEdit(!this.gesture, 'BUSY_USER_GESTURE', '用户正在编辑，请稍后重试');
  }
  transact(opts: EditOptions, change: (p: Project) => void, selection = this.selection, validate = opts.origin === 'agent') {
    this.guard(opts);
    const label = opts.origin === 'agent' ? 'Agent: ' + opts.label : opts.label;
    const next = commitProjectEdit(this.history, this.future, this.project, () => selection, label, change, {
      origin: opts.origin,
      revision: this.revision + 1,
      dryRun: opts.dryRun,
      validate: validate
        ? (next) => {
            validateProject(next);
            if (
              opts.origin === 'agent' &&
              (this.project.patterns !== next.patterns || this.project.regions !== next.regions)
            ) {
              const issue = expansionError(next);
              requireEdit(!issue, 'LIMIT_EXCEEDED', issue ?? '');
              validateNoteBudget(this.project, next);
            }
          }
        : undefined,
    });
    if (next !== this.project && !opts.dryRun) {
      this.project = next;
      this.selection = normalizeEditorSelection(next, selection);
      this.publish(label, opts.origin, 'edit');
    }
    return next;
  }
  batch(commands: Invocation[], opts: EditOptions, selection = this.selection) {
    this.guard(opts);
    requireEdit(Array.isArray(commands) && commands.length > 0, 'VALIDATION_FAILED', '命令列表为空');
    requireEdit(commands.length <= 64, 'LIMIT_EXCEEDED', '每笔事务最多 64 条命令');
    const previous = this.project,
      results: CommandResult[] = [];
    const observe = (trace: BatchTrace) => {
      try {
        opts.observeBatch?.(trace);
      } catch (error) {
        console.warn('Could not observe Agent edit batch', error);
      }
    };
    let budget = 5000, step: number | undefined;
    const ctx = {
      origin: opts.origin,
      fresh: idAllocator(previous),
      charge(count: number) {
        budget -= count;
        requireEdit(budget >= 0, 'LIMIT_EXCEEDED', '每笔事务最多处理 5000 个音符，请分批执行');
      },
    };
    try {
      const next = this.transact(
        opts,
        (p) => {
          for (const [index, call] of commands.entries()) {
            step = index + 1;
            requireEdit(call && typeof call.cmd === 'string', 'VALIDATION_FAILED', '命令缺少 cmd');
            results.push(registry.get(call.cmd).run(p, call.args ?? {}, ctx));
          }
          step = undefined;
        },
        selection,
        true,
      );
      const fields = ([...new Set([...Object.keys(previous), ...Object.keys(next)])] as (keyof Project)[]).filter(
        (k) => k !== 'modifiedAt' && previous[k] !== next[k],
      );
      const diffSummary = {
        changed: next !== previous,
        fields,
        created: results.reduce((s, r) => s + (r.created?.length ?? 0), 0),
        removed: results.reduce((s, r) => s + (r.removed?.length ?? 0), 0),
        affected: results.reduce((s, r) => s + (r.affected?.length ?? 0), 0),
      };
      observe({ project: next, results });
      return {
        ok: true,
        sessionId: this.sessionId,
        revision: this.revision,
        results: opts.dryRun ? [] : results,
        warnings: results.flatMap((r) => r.warnings ?? []),
        diffSummary,
      };
    } catch (error) {
      observe({ failedStep: step, results });
      if (error instanceof EditError) throw error;
      throw new EditError('VALIDATION_FAILED', error instanceof Error ? error.message : String(error));
    }
  }
  execute(cmd: string, args: unknown, opts: Omit<EditOptions, 'label'> & { label?: string }) {
    return this.batch([{ cmd, args }], { ...opts, label: opts.label ?? registry.get(cmd).title });
  }
  step(direction: 'undo' | 'redo', selection = this.selection, origin: Origin = 'user') {
    const from = direction === 'undo' ? this.history : this.future,
      to = direction === 'undo' ? this.future : this.history;
    if (origin === 'agent' && from.current.length) {
      const target = from.current.at(-1)!.project,
        locked = new Set(this.project.tracks.filter((t) => t.locked).map((t) => t.id));
      if (locked.size) {
        const sources = new Set(this.project.regions.filter((r) => locked.has(r.trackId)).map((r) => r.patternId));
        const same = <T>(a: T[], b: T[]) => a.length === b.length && a.every((v, i) => v === b[i]);
        requireEdit(
          same(
            this.project.tracks.filter((t) => locked.has(t.id)),
            target.tracks.filter((t) => locked.has(t.id)),
          ) &&
            same(
              this.project.regions.filter((r) => locked.has(r.trackId)),
              target.regions.filter((r) => locked.has(r.trackId)),
            ) &&
            same(
              this.project.patterns.filter((p) => sources.has(p.id)),
              target.patterns.filter((p) => sources.has(p.id)),
            ) &&
            same(
              (this.project.audioClips ?? []).filter((c) => locked.has(c.trackId)),
              (target.audioClips ?? []).filter((c) => locked.has(c.trackId)),
            ),
          'LOCKED',
          '此历史操作将修改锁定轨道',
        );
      }
    }
    const entry = stepEditHistory(from, to, this.project, () => selection);
    if (!entry) return;
    this.project = entry.project;
    this.selection = entry.selection;
    this.publish(entry.label, origin, direction);
    return entry;
  }
  undo() {
    return this.step('undo');
  }
  redo() {
    return this.step('redo');
  }
  replace(project: Project, reason: 'open' | 'new' | 'recover') {
    this.history.current = [];
    this.future.current = [];
    this.project = project;
    this.sessionId = uid();
    this.selection = emptySelection(project);
    this.gesture = false;
    this.publish(reason, 'import', 'replace');
  }
}
