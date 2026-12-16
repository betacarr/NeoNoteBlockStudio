import { notePropertiesEqual } from './editor-commands';
import { loopNoteCycles } from './expansion';
import { applyNoteBatch } from './note-edit';
import type { Note, Pattern, Project, Region, Track } from './types';

export interface RollSource {
  region: Region;
  pattern: Pattern;
  track: Track;
  color: string;
  locked: boolean;
  linked: boolean;
}
export interface RollOccurrence {
  source: RollSource;
  original: Note;
  cycle: number;
}
export interface MultiRoll {
  pattern: Pattern;
  primary: RollSource;
  sources: RollSource[];
  byId: Map<string, RollOccurrence>;
  problem?: string;
}

export const occurrenceId = (region: Region, cycle: number, id: string) => 'roll:' + JSON.stringify([region.id, cycle, id]);
const within = (r: Region, tick: number) => tick >= r.start && tick < r.start + r.length;
export const MAX_ROLL_OCCURRENCES = 250_000;

/** Project only sounding onsets. No virtual IDs, colors or timing offsets are persisted. */
export function projectMultiRoll(project: Project, ids: ReadonlySet<string>, primaryId: string, visible?: ReadonlySet<string>): MultiRoll | undefined {
  if (ids.size < 2 || !ids.has(primaryId)) return;
  const tracks = new Map(project.tracks.map(t => [t.id, t]));
  const patterns = new Map(project.patterns.map(p => [p.id, p]));
  const locked = new Set<string>(), counts = new Map<string, number>();
  for (const r of project.regions) {
    // A hidden alias is as unsafe to modify indirectly as a locked one.
    if (tracks.get(r.trackId)?.locked || (visible && !visible.has(r.trackId))) locked.add(r.patternId);
    counts.set(r.patternId, (counts.get(r.patternId) ?? 0) + 1);
  }
  const sources: RollSource[] = [];
  let end = 1;
  for (const region of project.regions) {
    if (!ids.has(region.id)) continue;
    const track = tracks.get(region.trackId), pattern = patterns.get(region.patternId);
    if (!track || track.kind === 'audio' || !pattern) continue;
    sources.push({ region, pattern, track, locked:locked.has(pattern.id), linked:region.loop || counts.get(pattern.id)! > 1, color:region.color ?? track.color });
    end = Math.max(end, region.start + region.length);
  }
  const primary = sources.find(s => s.region.id === primaryId);
  if (!primary || sources.length < 2) return;
  // Paint the primary last; changing it also disambiguates notes with identical starts and pitches.
  const byId = new Map<string, RollOccurrence>();
  const pattern: Pattern = { id:'roll:' + JSON.stringify(sources.map(s => s.region.id)), name:'多片段', length:end, notes:[] };
  for (const source of [...sources.filter(s => s !== primary), primary]) {
    const { region:r, pattern:p } = source;
    for (const n of p.notes) {
      if (!r.loop && (n.tick < r.offset || n.tick >= r.offset + r.length)) continue;
      const { first, last } = r.loop ? loopNoteCycles(n.tick, p.length, r.offset, r.length) : { first:0, last:0 };
      if (last - first + 1 > MAX_ROLL_OCCURRENCES - pattern.notes.length) {
        return { pattern:{...pattern,notes:[]}, byId:new Map(), sources, primary, problem:'展开音符超过 25 万个，请减少选中的片段。' };
      }
      for (let cycle = first; cycle <= last; cycle++) {
        const id = occurrenceId(r,cycle,n.id);
        pattern.notes.push({ ...n, id, tick:r.start + (n.tick + cycle * p.length - r.offset) });
        byId.set(id, { source, original:n, cycle });
      }
    }
  }
  return { pattern, sources, byId, primary };
}

/** Restrict both the drawing and the editable occurrences, never only the
 * canvas. Times, occurrence IDs and the viewport key stay in project space.
 * Linked edits could change other, now invisible occurrences: this transient
 * view makes such sources read-only instead of changing their real locks. */
export function focusRollSource(roll: MultiRoll): MultiRoll {
  if (roll.problem) throw new Error(roll.problem);
  const primary = roll.primary.linked ? { ...roll.primary, locked:true } : roll.primary;
  const byId = new Map<string, RollOccurrence>();
  const notes = roll.pattern.notes.filter(note => {
    const hit = roll.byId.get(note.id);
    if (!hit || hit.source !== roll.primary) return false;
    byId.set(note.id, primary === hit.source ? hit : { ...hit, source:primary });
    return true;
  });
  return { primary, sources:[primary], pattern:{ ...roll.pattern, notes }, byId };
}

/** Apply inside one session.transact draft. A conflict aborts the whole gesture, not a partial edit. */
export function commitMultiRoll(project: Project, roll: MultiRoll, candidate: Note[], selected?: ReadonlySet<string>): Map<string,string> {
  if (roll.problem) throw new Error(roll.problem);
  const after = new Map(candidate.map(n => [n.id,n]));
  if (candidate.length !== after.size) throw new Error('音符标识重复，已取消编辑。');
  const changes = new Map<string,Map<string,Note | undefined>>();
  const additions: Note[] = [], aliases = new Map<string,string>();
  function check(source: RollSource) {
    if (source.locked) throw new Error('此音符所在轨道或关联副本已锁定。');
    if (!changes.has(source.pattern.id)) changes.set(source.pattern.id,new Map());
    return changes.get(source.pattern.id)!;
  }
  function local(note: Note, source: RollSource, id: string, cycle: number) {
    const r=source.region, p=source.pattern;
    const tick=note.tick - r.start + r.offset - cycle * p.length;
    if (!within(r,note.tick) || tick < 0 || (r.loop && tick >= p.length)) {
      throw new Error('起音超出原片段或循环范围，请先更改片段范围。');
    }
    return { ...note, id, tick };
  }
  for (const before of roll.pattern.notes) {
    const next = after.get(before.id);
    // Include unchanged *selected* aliases in conflict checking. If two
    // occurrences land on different grids, a zero-delta occurrence matters
    // as much as a shifted one; never let the latter silently win.
    if (next && notePropertiesEqual(before,next) && !selected?.has(before.id)) continue;
    const { source, original, cycle } = roll.byId.get(before.id)!;
    const edits = check(source);
    const mapped = next && local(next, source, original.id, cycle);
    const previous = edits.get(original.id);
    if (edits.has(original.id) && !(previous && mapped ? notePropertiesEqual(previous,mapped) : previous === mapped)) {
      throw new Error('同一关联音符的编辑发生冲突，请只编辑其中一个位置。');
    }
    edits.set(original.id,mapped);
  }
  for (const next of candidate) {
    if (roll.byId.has(next.id)) continue;
    const { region, pattern } = roll.primary;
    if (!within(region,next.tick)) throw new Error('请在主片段范围内写入，或先切换「写入」片段。');
    check(roll.primary);
    const cycle = region.loop ? Math.floor((next.tick - region.start + region.offset) / pattern.length) : 0;
    additions.push(local(next, roll.primary, next.id, cycle));
    aliases.set(next.id, occurrenceId(region,cycle,next.id));
  }
  const batch: Parameters<typeof applyNoteBatch>[1][number][] = [];
  for (const [patternId, edits] of changes) {
    const source = roll.sources.find(s => s.pattern.id === patternId)!.pattern;
    const notes: Note[] = [];
    for (const note of source.notes) {
      const edited = edits.has(note.id) ? edits.get(note.id) : note;
      if (edited) notes.push(edited);
    }
    if (patternId === roll.primary.pattern.id) notes.push(...additions);
    // Pattern-level validation considers ALL referencing tracks, even unselected locked aliases.
    batch.push({target:{ patternId }, notes});
  }
  if (batch.length) applyNoteBatch(project, batch);
  return aliases;
}
