import { applyNoteEdit } from './note-edit';
import { createNoteClipboard, planNotePaste, type NoteClipboard } from './note-clipboard';
import { commitMultiRoll, MAX_ROLL_OCCURRENCES, type MultiRoll } from './multi-roll';
import type { Note, Project, Region } from './types';

/**
 * The roll clipboard contains *attacks*, not references to source notes. A loop
 * copied across two iterations yields two independent notes, each at the time
 * the user saw. Never infer a source track from the current write dropdown.
 */
export function captureRollNotes(project: Project, roll: MultiRoll, ids: ReadonlySet<string>,
    visible: ReadonlySet<string>, documentKey: number, cut = false): NoteClipboard {
  if (roll.problem) throw new Error(roll.problem);
  const notes: Note[] = [], routes: string[] = [];
  for (const note of roll.pattern.notes) {
    if (!ids.has(note.id)) continue;
    const source = roll.byId.get(note.id)?.source;
    if (!source || !visible.has(source.track.id)) throw new Error('选区含隐藏或已失效的轨道，请重新选择。');
    if (cut && source.locked) throw new Error('剪切目标或关联轨道已锁定。');
    if (cut && source.linked) throw new Error('剪切会同时改动循环或关联副本。请先用“复制”，或在编曲区创建独立副本。');
    notes.push(note);
    routes.push(source.track.id);
  }
  if (!notes.length || notes.length !== ids.size) throw new Error('请先选择要复制或剪切的音符。');
  return createNoteClipboard(project, notes, routes[0], documentKey, routes);
}

/**
 * Deliberately one destination. No automatic spreading to adjacent tracks and
 * no modulo wrap into an earlier cycle. Source clips can start at different
 * project times and have different crop offsets. Snap only the leading attack.
 */
export function planRollPaste(project: Project, destination: Region, roll: MultiRoll | undefined,
    clipboard: NoteClipboard, at: number, visible: ReadonlySet<string>, documentKey: number) {
  const track = project.tracks.find(t => t.id === destination.trackId);
  const pattern = project.patterns.find(p => p.id === destination.patternId);
  if (roll?.problem) throw new Error(roll.problem);
  if (!track || !pattern || !project.regions.includes(destination) || track.kind === 'audio'
      || (roll && roll.primary.region !== destination)) throw new Error('写入片段已变化，请重新选择。');
  if (!visible.has(track.id)) throw new Error('写入轨道已被折叠或筛选隐藏，请先显示它。');
  if (track.locked || roll?.primary.locked) throw new Error('写入片段或关联轨道已锁定。');
  if (destination.loop || project.regions.some(r => r.id !== destination.id && r.patternId === pattern.id)) {
    throw new Error('粘贴会改动循环或关联副本，请选择独立片段作为写入目标。');
  }
  if (roll && roll.pattern.notes.length + clipboard.notes.length > MAX_ROLL_OCCURRENCES) {
    throw new Error('粘贴后卷帘将超过 25 万个起音，请先减少选中的片段。');
  }
  const plan = planNotePaste(project, clipboard, at, track.id, documentKey);
  if (!plan.notes.length) throw new Error('剪贴板中没有音符。');
  const end = destination.start + destination.length;
  if (plan.notes.some(note => note.tick < destination.start || note.tick >= end)) {
    throw new Error('有起音超出写入片段，未粘贴。请移动播放头，或切换到更长的片段。');
  }
  const mapped = roll ? plan.notes : plan.notes.map(n => ({ ...n, tick: n.tick - destination.start + destination.offset }));
  return {
    ...plan,
    // Resolve the edit through the normal budget, alias and validation path.
    // The caller checks its generation and commits resources + notes together.
    apply(draft: Project): Set<string> {
      if (plan.instruments.length) draft.instruments.push(...plan.instruments);
      if (plan.assets.length) draft.assets.push(...plan.assets);
      if (roll) {
        const aliases = commitMultiRoll(draft, roll, roll.pattern.notes.concat(mapped));
        return new Set(mapped.map(n => aliases.get(n.id)!));
      }
      applyNoteEdit(draft, { patternId: pattern.id, regionId: destination.id, trackId: track.id }, pattern.notes.concat(mapped));
      return new Set(mapped.map(n => n.id));
    },
  };
}
