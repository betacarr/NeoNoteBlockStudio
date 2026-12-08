import { produce } from 'immer';
import type { EditorSelection } from './editor-selection';
import type { Project } from './types';
import { normalizeProjectTicks } from './project-time';

import type { Origin } from './session/origin';
export interface HistoryEntry { origin?: Origin; revision?: number; label: string; project: Project; selection: EditorSelection }
type Stack = { current: HistoryEntry[] };
type SelectionSnapshot = (project: Project) => EditorSelection;

export function commitProjectEdit(history: Stack, future: Stack, previous: Project,
  selectionSnapshot: SelectionSnapshot, label: string, change: (project: Project) => void, options: {origin?:Origin; revision?:number; dryRun?:boolean; validate?:(project:Project)=>void} = {}): Project {
  const changed = produce(previous, draft => { change(draft); });
  if (changed === previous) return previous;
  const next = produce(changed, draft => {
    normalizeProjectTicks(draft, previous);
    draft.modifiedAt = new Date().toISOString();
  });
  options.validate?.(next);
  if (options.dryRun) return next;
  history.current.push({ origin:options.origin, revision:options.revision, label, project: previous, selection: selectionSnapshot(previous) });
  if (history.current.length > 80) history.current.shift();
  future.current = [];
  return next;
}

export function stepEditHistory(from: Stack, to: Stack, current: Project, selectionSnapshot: SelectionSnapshot) {
  const entry = from.current.at(-1);
  if (!entry) return;
  to.current.push({ origin:entry.origin, revision:entry.revision, label: entry.label, project: current, selection: selectionSnapshot(current) });
  from.current.pop();
  return entry;
}
