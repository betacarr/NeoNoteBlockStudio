import { NBSX_SAVE_TIMESTAMP, sizeBudget } from './clipboard-resources';
import { notesUnchanged } from './editor-commands';
import { growEditedPattern } from './editor-interaction';
import { expansionError, MAX_PROJECT_TICK } from './expansion';
import { createMeterMap } from './meter';
import { validateProject } from './project';
import type { Note, Project } from './types';

export interface NoteEditTarget { patternId: string; regionId: string; trackId: string }
type NoteSourceTarget = { patternId: string; regionId?: never; trackId?: never };
const finiteTick = (value: unknown, minimum = 0): value is number => typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= MAX_PROJECT_TICK;

/** Count the actual saved representation without serializing embedded Base64. */
export function assertNoteEditBudget(project: Project): void {
  const budget = sizeBudget();
  if (project.midi && !project.assets.find(asset => asset.id === project.midi!.sourceAssetId)?.data) throw new Error('工程缺少嵌入的原始 MIDI 文件，无法完整保存音符修改。');
  if (project.provenance?.kind === 'flp' && !project.assets.find(asset => asset.id === project.provenance!.metadata.sourceAssetId)?.data) throw new Error('工程缺少嵌入的原始 FLP 文件，无法完整保存音符修改。');
  budget.addJson({ ...project, modifiedAt: NBSX_SAVE_TIMESTAMP, tracks: [], patterns: [], regions: [], instruments: [], assets: [],
    ...(project.midi ? { midi: { ...project.midi, conductor: [] } } : {}) });
  budget.addItems(project.tracks); budget.addItems(project.regions); budget.addItems(project.instruments);
  if (project.midi) budget.addItems(project.midi.conductor);
  project.patterns.forEach((pattern, index) => {
    if (index) budget.comma();
    budget.addJson({ ...pattern, notes: [], ...(pattern.midiEvents === undefined ? {} : { midiEvents: [] }) });
    budget.addItems(pattern.notes); if (pattern.midiEvents !== undefined) budget.addItems(pattern.midiEvents);
  });
  project.assets.forEach((asset, index) => { if (index) budget.comma(); budget.addAsset(asset); });
  budget.finish();
}

/** One atomic final boundary for draw, drag, keyboard, quantize and inspectors.
 * The supplied array is a candidate, never a request to mutate original notes.
 */
function prepareNoteEdit(snapshot: Project, target: NoteEditTarget | NoteSourceTarget, notes: Note[]) {
  const sources = snapshot.patterns.filter(item => item.id === target.patternId);
  if (sources.length > 1) throw new Error('音符编辑目标的对象 ID 重复。');
  const pattern = sources[0];
  if (!pattern) throw new Error('音符编辑的片段、源或轨道已失效，请重新选择。');
  const owners = target.regionId === undefined
    ? snapshot.regions.filter(item => item.patternId === pattern.id)
    : snapshot.regions.filter(item => item.id === target.regionId);
  if (target.regionId !== undefined && (owners.length === 0 || owners[0].patternId !== pattern.id || owners[0].trackId !== target.trackId)) {
    throw new Error('音符编辑的片段、源或轨道已失效，请重新选择。');
  }
  const ownerIds = new Set(owners.map(item => item.id)), trackIds = new Set(owners.map(item => item.trackId));
  const tracks = snapshot.tracks.filter(item => trackIds.has(item.id));
  if (ownerIds.size !== owners.length || new Set(tracks.map(item => item.id)).size !== tracks.length) throw new Error('音符编辑目标的对象 ID 重复。');
  if (tracks.length !== trackIds.size) throw new Error('音符编辑的片段、源或轨道已失效，请重新选择。');
  if (tracks.some(track => track.locked)) throw new Error('轨道已锁定，无法修改音符。');
  if (!Array.isArray(notes) || notes.some(note => !note || typeof note !== 'object')) throw new Error('候选音符内容无效。');
  // Also support callers passing a candidate that shares draft notes. Plain
  // immutable candidates keep their array and object identities unchanged.
  let unwrapped: Note[] | undefined;
  for (let index = 0; index < notes.length; index++) {
    const note = notes[index]; let value = isDraft(note) ? current(note) : note;
    if (value.midiSource && isDraft(value.midiSource)) value = { ...value, midiSource: current(value.midiSource) };
    if (!unwrapped && value !== note) unwrapped = notes.slice(0, index);
    if (unwrapped) unwrapped.push(value);
  }
  notes = unwrapped ?? notes;
  if (notesUnchanged(pattern.notes, notes)) return false;

  const previous = new Map(pattern.notes.map(note => [note.id, note.tick]));
  let required = pattern.length, recount = notes.length !== pattern.notes.length;
  for (const note of notes) {
    if (!finiteTick(note.tick) || !finiteTick(note.duration)) throw new Error('音符开始时间和时值必须是 0 至 1e12 之间的有限数字。');
    if (!Number.isInteger(note.tick) || !Number.isInteger(note.duration)) throw new Error('音符开始时间和时值必须为整数 tick。');
    if (previous.get(note.id) !== note.tick) {
      recount = true;
      if (note.tick >= pattern.length) required = Math.max(required, note.tick + 1);
    }
  }
  const candidatePattern = { ...pattern, notes }, regionLengths = new Map<string, number>();
  if (required > pattern.length) {
    if (owners.length === 0) {
      candidatePattern.length = required;
    } else if (owners.length === 1) {
      const [region] = owners;
      const candidateRegion = { ...region };
      growEditedPattern(snapshot, candidateRegion, candidatePattern, required);
      if (candidateRegion.length !== region.length) regionLengths.set(region.id, candidateRegion.length);
    } else {
      // A shared source has no single arrangement origin for rounding its end.
      candidatePattern.length = Math.max(required, createMeterMap(snapshot).barSnap(required, 'ceil'));
      for (const owner of owners) {
        if (!owner.loop && Math.abs(owner.offset + owner.length - pattern.length) < 1e-6) {
          regionLengths.set(owner.id, Math.max(1, candidatePattern.length - owner.offset));
        }
      }
    }
  }
  if (!finiteTick(candidatePattern.length, 1) || [...regionLengths.values()].some(length => !finiteTick(length, 1))) throw new Error('音符修改后的小节进位、源长度或片段长度超过 1e12，请缩短开始位置。');
  return { candidatePattern, regionLengths, recount: recount || candidatePattern.length !== pattern.length };
}

export function applyNoteEdit(project: Project, target: NoteEditTarget | NoteSourceTarget, notes: Note[]): boolean {
  return applyNoteBatch(project, [{ target, notes }]);
}

/** Validate the final project once per gesture, not once per pattern. Each
 * target is prepared against the same immutable snapshot. No writes occur
 * until all per-source guards and project-wide invariants have passed. */
export function applyNoteBatch(project: Project, edits: readonly {target: NoteEditTarget | NoteSourceTarget; notes: Note[]}[]): boolean {
  try {
    // current() includes earlier changes made inside the enclosing transaction.
    const snapshot = isDraft(project) ? current(project) : project;
    const changed = new Map<string, Project['patterns'][number]>();
    const seen = new Set<string>(), regionLengths = new Map<string, number>();
    let recount = false;
    for (const { target, notes } of edits) {
      if (seen.has(target.patternId)) throw new Error('音符编辑目标的对象 ID 重复。');
      seen.add(target.patternId);
      const plan = prepareNoteEdit(snapshot, target, notes);
      if (!plan) continue;
      changed.set(target.patternId, plan.candidatePattern);
      for (const [id, length] of plan.regionLengths) regionLengths.set(id, length);
      recount ||= plan.recount;
    }
    if (!changed.size) return false;
    const candidate: Project = { ...snapshot,
      patterns: snapshot.patterns.map(item => changed.get(item.id) ?? item),
      regions: regionLengths.size ? snapshot.regions.map(item => regionLengths.has(item.id) ? { ...item, length: regionLengths.get(item.id)! } : item) : snapshot.regions,
    };
    validateProject(candidate);
    // Preserve repair access to legacy over-expanded files for non-onset edits.
    if (recount) {
      const error = expansionError(candidate, true); if (error) throw new Error(error);
    }
    assertNoteEditBudget(candidate);
    for (const destination of project.patterns) {
      const next = changed.get(destination.id);
      if (!next) continue;
      destination.notes = next.notes;
      if (destination.length !== next.length) destination.length = next.length;
    }
    if (regionLengths.size) {
      for (const item of project.regions) {
        const length = regionLengths.get(item.id);
        if (length !== undefined) item.length = length;
      }
    }
    return true;
  } catch (error) {
    const message = (error instanceof Error ? error.message : '候选音符参数或引用无效。').replace(/^粘贴后工程/, '音符修改后工程');
    throw new Error(`无法提交音符修改：${message}`);
  }
}
import { current, isDraft } from 'immer';
