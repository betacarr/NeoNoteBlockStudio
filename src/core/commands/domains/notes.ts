import { applyNoteEdit } from '../../note-edit';
import { requireEdit } from '../../session/origin';
import { newNote } from '../../project';
import { snapTick } from '../../time';
import type { Note, Project } from '../../types';
import { defineCommand as command, writablePattern, type Context } from '../command';
import { obj, num, id, list, type Spec } from '../schema';
import { timeInput, calculatedTick, durationTicks, type TimeInput } from '../time-input';
import { pitchInput, toMidi } from '../pitch-input';

const localTime = (description: string): Spec<TimeInput> & { description: string } => ({ ...timeInput, description: timeInput.description + description });
const sourcePosition = localTime('片段源内起音位置，从源 tick 0 开始。接受 tick 数字、{tick}、{beats}（四分音符）、{seconds} 或按工程速度/拍号图从起点换算的“小节:拍:tick”。');
const properties = {
  tick: sourcePosition,
  midi: pitchInput,
  duration: localTime('音符时值。接受 tick 数字、{tick}、{beats}（四分音符）、{seconds} 或“小节:拍:tick”（从工程原点换算为 tick 数）。{seconds} 按速度图从源内起音位置换算。新建时省略此字段默认为 240 tick。'),
  velocity: num(0, 1),
  pan: num(-1, 1),
  detune: num(-32768, 32767),
  height: num(-64, 64),
  instrumentId: id,
};
const noteInput = obj({ tick: sourcePosition, midi: pitchInput }, properties);
const target = { patternId: id, noteIds: list(id) };
type Patch = Partial<Omit<Note, 'tick' | 'midi' | 'duration' | 'id'>> & {
  tick?: TimeInput;
  midi?: string | number;
  duration?: TimeInput;
};
function patch(p: Project, note: Note, input: Patch): Note {
  const { tick, midi, duration, ...fields } = input;
  const start = tick === undefined ? note.tick : calculatedTick(p, tick);
  return {
    ...note,
    ...fields,
    tick: Math.round(start),
    ...(midi === undefined ? {} : { midi: toMidi(midi) }),
    ...(duration === undefined ? {} : { duration: durationTicks(p, duration, start, tick) }),
  };
}
function change(p: Project, patternId: string, ids: string[], ctx: Context, fn: (n: Note) => Note | null) {
  ctx.charge(ids.length);
  const pat = writablePattern(p, patternId),
    wanted = new Set(ids);
  requireEdit(wanted.size === ids.length, 'VALIDATION_FAILED', '重复的音符 ID');
  const notes: Note[] = [];
  for (const n of pat.notes) {
    if (!wanted.delete(n.id)) notes.push(n);
    else {
      const next = fn(n);
      if (next) notes.push(next);
    }
  }
  requireEdit(wanted.size === 0, 'NOT_FOUND', '片段源中找不到目标音符');
  applyNoteEdit(p, { patternId }, notes);
  return { affected: ids };
}
export const noteCommands = [
  command('note.add', '按片段源内位置添加音符', obj({ patternId: id, notes: list(noteInput) }), (p, a, c) => {
    const pat = writablePattern(p, a.patternId);
    c.charge(a.notes.length);
    const notes = a.notes.map((n) => patch(p, { ...newNote(0, 60), id: c.fresh() }, n));
    applyNoteEdit(p, { patternId: pat.id }, [...pat.notes, ...notes]);
    return { created: notes.map((n) => n.id) };
  }),
  command(
    'note.update',
    '修改片段源内的音符位置、时值或其他属性',
    obj({ patternId: id, updates: list(obj({ noteId: id, patch: obj({}, properties) })) }),
    (p, a, c) => {
      const patches = new Map(a.updates.map((u) => [u.noteId, u.patch]));
      return change(
        p,
        a.patternId,
        a.updates.map((u) => u.noteId),
        c,
        (n) => patch(p, n, patches.get(n.id)!),
      );
    },
  ),
  command('note.delete', '删除音符', obj(target), (p, a, c) => {
    change(p, a.patternId, a.noteIds, c, () => null);
    return { removed: a.noteIds };
  }),
  command('note.transpose', '移调', obj({ ...target, semitones: num(-127, 127, true) }), (p, a, c) =>
    change(p, a.patternId, a.noteIds, c, (n) => ({ ...n, midi: n.midi + a.semitones })),
  ),
  command('note.quantize', '按片段源内的固定步长量化音符', obj({
    ...target,
    step: localTime('从片段源 tick 0 开始的固定量化步长。接受 tick 数字、{tick}、{beats}（四分音符）、{seconds} 或“小节:拍:tick”，从工程原点换算为正的 tick 数。'),
  }), (p, a, c) => {
    const step = calculatedTick(p, a.step);
    requireEdit(step > 0, 'VALIDATION_FAILED', '量化步长必须大于零');
    return change(p, a.patternId, a.noteIds, c, (n) => ({ ...n, tick: snapTick(n.tick, step) }));
  }),
  command('note.setVelocity', '修改力度', obj({ ...target, velocity: num(0, 1) }), (p, a, c) =>
    change(p, a.patternId, a.noteIds, c, (n) => ({ ...n, velocity: a.velocity })),
  ),
  command(
    'note.humanize',
    '人性化音符',
    obj({ ...target, seed: num(0, 0xffffffff, true) }, { ticks: num(0, 100000, true), velocity: num(0, 1) }),
    (p, a, c) => {
      let seed = a.seed;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (seed / 0x100000000) * 2 - 1;
      };
      return change(p, a.patternId, a.noteIds, c, (n) => ({
        ...n,
        tick: Math.max(0, n.tick + Math.round(random() * (a.ticks ?? 0))),
        velocity: Math.max(0, Math.min(1, n.velocity + random() * (a.velocity ?? 0))),
      }));
    },
  ),
];
