import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { openNbsx, saveNbsx } from '../src/core/container';
import { commitMultiRoll, projectMultiRoll } from '../src/core/multi-roll';
import { createNoteClipboard, planNotePaste } from '../src/core/note-clipboard';
import { captureRollNotes, planRollPaste } from '../src/core/roll-clipboard';
import { createProject, newNote, newTrack } from '../src/core/project';
import type { Project } from '../src/core/types';

function fixture() {
  const p = createProject();
  p.ppq = 960;
  p.tracks = Array.from({ length: 4 }, (_, i) => ({ ...newTrack('Voice ' + i, i, 'harp'), id: 't' + i }));
  p.regions = p.tracks.map((track, i) => ({
    id: 'r' + i, trackId: track.id, patternId: 'p' + i, start: [0, 1920, 960, 1920][i],
    length: 11520, offset: [120, 960, 360, 0][i], loop: false,
  }));
  p.patterns = p.regions.map((r, i) => ({ id: r.patternId, name: 'P' + i, length: 15360, notes: [
    { ...newNote([350, 2060, 7800, 480][i], 60 + i, 400 + i * 100), id: 'n' + i,
      velocity: .4 + i * .1, pan: i ? -.1 * i : 0, detune: 3 + i, midiSource: { onOrder: 2, offOrder: 6, offSourceTrack: i, releaseVelocity: 21 + i } },
  ] }));
  return p;
}
const lanes = (p: Project) => arrangementTrackVisibility(p).visible;
const rollOf = (p: Project, primary = 'r2') =>
  projectMultiRoll(p, new Set(['r0','r1','r2']), primary, lanes(p))!;
const initial = (p: Project) => {
  const roll = rollOf(p), ids = new Set(roll.pattern.notes.filter(n => n.midi < 62).map(n => n.id));
  return captureRollNotes(p, roll, ids, lanes(p), 7);
};
describe('Projected clipboard: heard attacks in project time, one explicit destination', () => {
  it('retains rhythm and source properties, creates new ids and reselects pasted occurrences after crop mapping', () => {
    const p = fixture(), roll = rollOf(p), clip = initial(p);
    expect(clip.notes.map(n => n.tick)).toEqual([230,3020]);
    const plan = planRollPaste(p, p.regions[2], roll, clip, 4320, lanes(p), 7);
    let ids = new Set<string>();
    const next = produce(p, draft => { ids = plan.apply(draft); });
    const disk = openNbsx(saveNbsx(next));
    expect(disk.patterns[0]).toEqual(p.patterns[0]);
    expect(disk.patterns[1]).toEqual(p.patterns[1]);
    expect(disk.patterns[2].notes.slice(1).map(n => [n.tick,n.midi,n.duration,n.velocity,n.pan,n.detune,n.midiSource?.releaseVelocity]))
      .toEqual([[3720,60,400,.4,0,3,21],[6510,61,500,.5,-.1,4,22]]);
    expect(disk.patterns[2].notes.every(n => !n.id.startsWith('roll:'))).toBe(true);
    expect(rollOf(disk).pattern.notes.filter(n => ids.has(n.id)).map(n => n.tick)).toEqual([4320,7110]);
    expect(next.regions).toBe(p.regions);
    expect(next.patterns[3]).toBe(p.patterns[3]);
  });
  it('preserves NoteOff routes only for notes from the exact destination track and document', () => {
    const p = fixture(), clip = initial(p), paste = (key: number) =>
      planNotePaste(p, clip, 4320, 't1', key).notes.map(n => n.midiSource?.offSourceTrack);
    expect(paste(7)).toEqual([undefined,1]);
    expect(paste(8)).toEqual([undefined,undefined]);
    expect(() => planNotePaste(p, { ...clip, sourceTrackIds:['t0'] }, 0, 't1', 7)).toThrow(/来源轨道/);
  });
  it('maps either direction across one- and multi-region rolls, rescaling PPQ once for a new project', () => {
    const p = fixture(), q = fixture();
    q.ppq = 480;
    const clip = initial(p);
    const plan = planRollPaste(q, q.regions[2], undefined, clip, 1920, lanes(q), 8);
    const next = produce(q, draft => { plan.apply(draft); });
    expect(next.patterns[2].notes.slice(1).map(n => [n.tick,n.duration])).toEqual([[1320,200],[2715,250]]);
    const single = createNoteClipboard(p, p.patterns[0].notes, 't0', 7);
    const toMany = planRollPaste(q, q.regions[1], rollOf(q, 'r1'), single, 1920, lanes(q), 8);
    expect(produce(q, draft => { toMany.apply(draft); }).patterns[1].notes.at(-1)?.tick).toBe(960);
  });
  it('refuses partial paste, stale destinations, locked or invisible tracks without mutating source data', () => {
    const p = fixture(), clip = initial(p), r = rollOf(p);
    const plan = (at: number) => planRollPaste(p, p.regions[2], r, clip, at, lanes(p), 7);
    expect(() => plan(959)).toThrow(/超出/);
    expect(() => plan(9690)).toThrow(/超出/); // last onset at the exclusive end
    expect(() => planRollPaste(p, p.regions[1], r, clip, 4320, lanes(p), 7)).toThrow(/变化/);
    expect(() => planRollPaste(p, p.regions[2], r, clip, 4320, new Set(['t1']), 7)).toThrow(/隐藏/);
    const invalid = new Set([r.pattern.notes[0].id, 'stale']);
    expect(() => captureRollNotes(p,r,invalid,lanes(p),7,true)).toThrow(/选择/);
    p.tracks[2].locked = true;
    expect(() => plan(4320)).toThrow(/锁定/);
    expect(p.patterns.every(pt => pt.notes.length === 1)).toBe(true);
  });
  it('can copy loop occurrences but never cuts one by implicitly deleting its siblings or pastes into a loop', () => {
    const p = fixture();
    p.patterns[0].length = 3840; p.regions[0].loop = true;
    const roll = rollOf(p), ids = new Set(roll.pattern.notes.filter(n => n.midi === 60).map(n => n.id));
    const copy = captureRollNotes(p,roll,ids,lanes(p),7);
    expect(copy.notes.map(n => n.tick)).toEqual([230,4070,7910]);
    expect(() => captureRollNotes(p,roll,ids,lanes(p),7,true)).toThrow(/循环/);
    expect(() => planRollPaste(p,p.regions[0],rollOf(p,'r0'),copy,230,lanes(p),7)).toThrow(/循环/);
    const placed = planRollPaste(p,p.regions[2],roll,copy,1920,lanes(p),7);
    expect(new Set(placed.notes.map(n => n.id)).size).toBe(3);
  });
  it('protects linked sources even when the alias is outside the current selection, filtered or folded', () => {
    const p=fixture(), clip=initial(p);
    p.regions[3].patternId='p0';
    const shared=rollOf(p,'r0');
    expect(() => captureRollNotes(p,shared,new Set([shared.pattern.notes.at(-1)!.id]),lanes(p),7,true)).toThrow(/关联/);
    expect(() => planRollPaste(p,p.regions[0],undefined,clip,4320,lanes(p),7)).toThrow(/关联/);
    p.arrangementTrackGroups=[{id:'g',name:'G',trackIds:['t2','t3'],collapsed:true}];
    expect(rollOf(p,'r0').primary.locked).toBe(true);
    expect(() => planRollPaste(p,p.regions[2],undefined,clip,4320,lanes(p),7)).toThrow(/隐藏/);
    p.arrangementTrackGroups=undefined;
    p.tracks[3].instrumentId='bell';
    const visible=arrangementTrackVisibility(p,'harp').visible;
    expect(projectMultiRoll(p,new Set(['r0','r1']),'r0',visible)!.primary.locked).toBe(true);
  });
  it('rejects conflicting edits of selected aliases, including an already-on-grid occurrence', () => {
    const p=fixture();
    p.regions[3].patternId='p0';
    const r=projectMultiRoll(p,new Set(['r0','r3']),'r0',lanes(p))!;
    const selected=new Set(r.pattern.notes.map(n=>n.id));
    const changed=r.pattern.notes.map((n,i)=>i===0?{...n,tick:n.tick+10}:n);
    expect(()=>produce(p,d=>{commitMultiRoll(d,r,changed,selected);})).toThrow(/冲突/);
    expect(p.patterns[0].notes[0].tick).toBe(350);
  });
});
