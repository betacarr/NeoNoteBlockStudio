import { selectionAfterTrackDelete, type EditorSelection } from './editor-selection';
import { filterTracks } from './track-filter';
import { deleteTrack, inspectTrackDelete } from './track-management';
import type { Project } from './types';

interface TrackTarget {
  snapshot: Project;
  targetTrackId?: string;
  filter: string;
  current(): boolean;
}
interface Editor {
  selectionSnapshot(project: Project): EditorSelection;
  commit(label: string, change: (draft: Project) => void): Project;
  restoreSelection(project: Project, selection: EditorSelection): void;
}
type Result = { ok: false; reason?: string } | { ok: true; name: string; selection: EditorSelection };

export function executeTrackDelete(prepareTarget: () => TrackTarget | undefined, explicitId: string | undefined, editor: Editor): Result {
  const target = prepareTarget();
  if (!target) return { ok: false };
  const { snapshot, filter } = target;
  const id = explicitId ?? target.targetTrackId;
  if (!target.current()) return { ok: false };
  if (!id) return { ok: false, reason: '请选择轨道。' };
  const visible = new Set(filterTracks(snapshot.tracks, filter).map(track => track.id));
  const inspected = inspectTrackDelete(snapshot, id, visible);
  if (!inspected.ok) return inspected;
  const saved = editor.selectionSnapshot(snapshot);
  if (!target.current()) return { ok: false };
  const after = editor.commit('删除轨道', draft => { deleteTrack(draft, id, visible); });
  if (after === snapshot) return { ok: false };
  const selection = selectionAfterTrackDelete(snapshot, after, saved, id, filter);
  editor.restoreSelection(after, selection);
  return { ok: true, name: snapshot.tracks.find(track => track.id === id)!.name, selection };
}
