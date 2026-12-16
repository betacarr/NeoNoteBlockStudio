import { describe, expect, it } from 'vitest';
import { createProject, flattenNotes, newNote, newTrack, validateProject } from '../src/core/project';
import { openNbsx, saveNbsx } from '../src/core/container';
import { createTempoMap } from '../src/core/time';
import { createMeterMap } from '../src/core/meter';
import { createDefaultDelay } from '../src/core/delay';
import { planTimeRange, type TimeEdit } from '../src/core/time-range-edit';
import { ProjectSession } from '../src/core/session/session';
import type { Project } from '../src/core/types';

const q = 960;
const copy: TimeEdit = { operation: 'copy', start: 4*q, end: 8*q, destination: 12*q };
const apply = (p: Project, args: Partial<TimeEdit> = {}) => {
  const result = planTimeRange(p, { ...copy, ...args });
  if (!result.ok) throw new Error(result.reason);
  return result;
};
const attacks = (p: Project) => flattenNotes(p, true).map(n => [n.absoluteTick / q, n.midi]);
function seed() {
  const p = createProject('Range');
  p.cycle = { start: 4*q, end: 8*q, enabled: true };
  p.tempos = [{ tick: 0, bpm: 120 }, { tick: 6*q, bpm: 90 }, { tick: 8*q, bpm: 150 }];
  p.regions[0].length = p.patterns[0].length = 16*q;
  p.patterns[0].notes = [5,7,8,13].map((b,i) => newNote(b*q,60+i));
  p.sections = [{ id: 'verse', name: 'Verse', start: 4*q, length: 4*q }, { id: 'next', name: 'Next', start: 12*q, length: 4*q }];
  return p;
}
function blocked(p: Project, args: Partial<TimeEdit>, message: RegExp) {
  const snapshot = structuredClone(p);
  const result = planTimeRange(p, { ...copy, ...args });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toMatch(message);
  expect(p).toStrictEqual(snapshot);
}

describe('cycle range ripple / all tracks', () => {
  it('seeds both tempo seams, excludes the right attack and restores the entire project in a single undo', () => {
    const p = seed(), original = structuredClone(p);
    const { project: result, regionIds } = apply(p);
    expect(p).toStrictEqual(original);
    expect(result.tempos.map(t => [t.tick/q,t.bpm])).toEqual([[0,120],[6,90],[8,150],[12,120],[14,90],[16,150]]);
    expect(result.sections?.map(t => [t.start/q,t.name])).toEqual([[4,'Verse'],[12,'Verse'],[16,'Next']]);
    expect(attacks(result)).toEqual([[5,60],[7,61],[8,62],[13,60],[15,61],[17,63]]);
    const tempo = createTempoMap(result);
    expect([13,15,17].map(b => tempo.seconds(b*q).toFixed(6))).toEqual(['6.433333','7.600000','8.666667']);
    expect(regionIds).toHaveLength(1);
    const session = new ProjectSession(p);
    session.transact({ label: '编排', origin: 'user' }, draft => { Object.assign(draft, result); });
    const edited = session.project;
    session.undo(); expect(session.project).toStrictEqual(original);
    session.redo(); expect(session.project).toStrictEqual(edited);
    const reopened = openNbsx(saveNbsx(edited));
    expect(reopened.tempos).toEqual(result.tempos);
    expect(reopened.sections).toEqual(result.sections);
    expect(reopened.cycle).toEqual(result.cycle);
    expect(attacks(reopened)).toEqual(attacks(result));
  });

  it('handles truncated bars, 7/8 to 3/8, implicit start meter and metronome metadata', () => {
    const p = seed();
    p.timeSignatures = [{tick:3*q,numerator:7,denominator:8,metronome:36,thirtyseconds:9},
      {tick:6*q+q/2,numerator:3,denominator:8},{tick:8*q,numerator:5,denominator:4}];
    const result = apply(p, { destination: 11*q+q/2 }).project;
    expect(result.timeSignatures.map(s => [s.tick/q,s.numerator,s.denominator])).toEqual([
      [0,4,4],[3,7,8],[6.5,3,8],[8,5,4],[11.5,7,8],[14,3,8],[15.5,5,4],
    ]);
    expect(result.timeSignatures[4]).toMatchObject({metronome:36,thirtyseconds:9});
    expect(attacks(result).slice(-3)).toEqual([[12.5,60],[14.5,61],[17,63]]);
  });

  it('keeps marker and chord ownership at seams, including undoable trim sources', () => {
    const p = seed();
    p.markers = [4,7,8,12,14].map(t => ({id:'m'+t,name:String(t),tick:t*q}));
    p.chordTrack = [{name:'A',start:0,end:16*q,chords:[{name:'C',start:0,end:6*q},{name:'G',start:6*q,end:16*q}]}];
    p.regions[0].chords = [{ name:'DM',start:4*q,end:7*q }];
    const result = apply(p).project;
    expect(result.markers?.map(m => [m.name,m.tick/q])).toEqual([['4',4],['7',7],['8',8],['4',12],['7',15],['12',16],['14',18]]);
    expect(result.chordTrack?.flatMap(g=>g.chords.map(c=>[c.name,c.start/q,c.end/q]))).toEqual([
      ['C',0,6],['G',6,12],['C',12,14],['G',14,16],['G',16,20],
    ]);
    expect(result.chordTrack?.[1].trimSource?.end).toBe(24*q);
    const moved = apply(result,{ operation:'move', start:12*q, end:16*q, destination:0 }).project;
    expect(moved.chordTrack?.[0].chords[0]).toEqual({ name:'C',start:0,end:2*q });
    expect(moved.chordTrack?.[0].trimSource?.start).toBe(-4*q);
    expect(moved.regions.find(r=>r.start===0)?.chords).toEqual(p.regions[0].chords);
    validateProject(openNbsx(saveNbsx(moved)));
  });

  it('splices unrolled clips without taking offset modulo and isolates linked, muted and folded tracks', () => {
    const p = seed();
    p.patterns[0].length = 4*q;
    p.patterns[0].notes = [1,3,5].map((n,i) => newNote(n*q,60+i));
    Object.assign(p.regions[0], { loop:true, offset:8*q });
    p.tracks.push({ ...newTrack('Other'), muted:true });
    p.arrangementTrackGroups = [{id:'fold',name:'Hidden',collapsed:true,trackIds:[p.tracks[1].id]}];
    p.regions.push({ ...p.regions[0], id:'other', trackId:p.tracks[1].id });
    const original = attacks(p);
    const {project: result, regionIds, affectedTracks} = apply(p);
    expect(regionIds).toHaveLength(2);expect(affectedTracks).toBe(2);
    expect(result.regions.filter(r=>regionIds.includes(r.id)).map(r=>r.offset/q)).toEqual([12,12]);
    expect(new Set(result.regions.map(r=>r.patternId)).size).toBe(6);
    const expected = [...original.filter(([t]) => t<12), ...original.filter(([t])=>4<=t&&t<8).map(([t,m])=>[t+8,m]),
      ...original.filter(([t]) => t>=12).map(([t,m])=>[t+4,m])];
    expect(attacks(result)).toEqual(expected);
    const copyId = result.regions.find(r=>r.id===regionIds[0])!.patternId;
    result.patterns.find(p=>p.id===copyId)!.notes[0].midi = 88;
    expect(result.patterns.filter(p=>p.id!==copyId).every(p=>p.notes[0].midi===60)).toBe(true);
    expect(attacks(p)).toEqual(original);
  });

  it('separates moved chord and note data from copied metadata and keeps MIDI initialization at zero', () => {
    const p = seed();
    p.assets.push({id:'raw',name:'raw.mid',mime:'audio/midi',data:'AA=='});
    p.midi = {schema:1,format:1,sourceAssetId:'raw',conductor:[
      {id:'init',tick:0,order:0,event:{type:'keySignature',key:-3,scale:0,meta:true,deltaTime:0}},
      {id:'lyric',tick:7*q,order:1,event:{type:'lyrics',text:'Cue',meta:true,deltaTime:0}},
      {id:'end',tick:16*q,order:2,event:{type:'endOfTrack',meta:true,deltaTime:0}},
    ]};
    p.patterns[0].midiEvents=[{id:'program',tick:0,order:0,event:{type:'programChange',channel:0,programNumber:11,deltaTime:0}}];
    const result = apply(p).project;
    expect(result.midi?.conductor.map(e=>[e.tick/q,e.event.type])).toEqual([[0,'keySignature'],[7,'lyrics'],[15,'lyrics'],[20,'endOfTrack']]);
    expect(new Set(result.patterns.map(x=>x.midiEvents![0].id)).size).toBe(3);
    expect(result.assets[0].data).toBe('AA==');
  });
});

describe('splice invariants', () => {
  it('matches a beatwise reference splice for all four modes across both directions and half-beat cuts', () => {
    const p = seed(), stride=q/2;
    p.patterns[0].notes = Array.from({length:32}, (_,i)=>newNote(i*stride,42+i,stride));
    p.timeSignatures.push({tick:2*q,numerator:7,denominator:8},{tick:6*q,numerator:3,denominator:8},{tick:10*q,numerator:5,denominator:4});
    const read = (p: Project, count:number) => {
      const tempo=createTempoMap(p), meter=createMeterMap(p), notes=new Map(flattenNotes(p).map(n=>[n.absoluteTick,n.midi]));
      return Array.from({length:count}, (_,i)=> {
        const at=i*stride;
        return [notes.get(at), tempo.at(at).bpm, meter.at(at).numerator, meter.at(at).denominator];
      });
    };
    const base=read(p,32);
    for (const [l,r] of [[0,4],[1,9],[8,16],[12,27]]) for (const at of [0,4,9,12,16,25,32]) {
      for (const operation of ['copy','move','remove','gap'] as const) {
        if (operation==='move' && at>=l && at<=r) continue;
        const result=apply(p,{start:l*stride,end:r*stride,destination:at*stride,operation}).project;
        const expected=base.slice(), insert=base.slice(l,r);
        if (operation==='remove' || operation==='move') expected.splice(l,r-l);
        if (operation==='copy' || operation==='move') expected.splice(operation==='move'&&at>r?at-(r-l):at,0,...insert);
        if (operation==='gap') expected.splice(at,0,...insert.map(()=>[undefined,...(base[at]??base[31]).slice(1)]));
        expect(read(result,expected.length),JSON.stringify({operation,l,r,at})).toEqual(expected);
      }
    }
  });
  it('deletes only patterns orphaned by a removal; pre-existing free sources survive', () => {
    const p=seed();
    p.patterns.push({id:'unused',name:'scratch',notes:[],length:q});
    const result=apply(p,{operation:'remove',start:0,end:16*q}).project;
    expect(result.patterns.map(p=>p.id)).toEqual(['unused']);
    expect(result.regions).toEqual([]); expect(result.tempos).toEqual([{tick:0,bpm:150}]);
    expect(result.cycle).toBeUndefined();
    validateProject(openNbsx(saveNbsx(result)));
  });
  it('rejects locked, referenced, audio and stateful projects atomically', () => {
    const locked=seed();locked.tracks.push({...newTrack('Locked'),locked:true});
    blocked(locked,{},/锁定/);
    const ref=seed();ref.reference={assetId:'ref',startTick:0,gain:1};
    blocked(ref,{},/参考轨/);
    const audio=seed();
    audio.tracks.push({...newTrack('Voice'),kind:'audio'});
    audio.assets.push({id:'voice',name:'voice.wav',mime:'audio/wav',data:'AA=='});
    audio.audioClips=[{id:'m1',trackId:audio.tracks[1].id,assetId:'voice',name:'Voice',start:8*q,offsetSeconds:0,durationSeconds:1}];
    validateProject(audio);
    blocked(audio,{},/含音频/);
    const fx=seed();fx.tracks[0].delay={...createDefaultDelay(),enabled:true};
    blocked(fx,{},/Delay/);
    const expression=seed();expression.patterns[0].midiEvents=[
      {id:'pedal',order:1,tick:5*q,event:{type:'controller',channel:0,controllerType:64,value:127,deltaTime:0}},
    ];
    blocked(expression,{},/MIDI/);
  });
  it('rejects move within the source, either adjacent edge, invalid coordinates and overflow', () => {
    for (const beat of [4,5,8]) blocked(seed(),{operation:'move',destination:beat*q},/之外/);
    for (const destination of [-1, NaN, 10.5, Infinity, 1e12]) blocked(seed(),{destination},/位置/);
    blocked(seed(),{start:8*q},/循环/);
    const beyond=seed();beyond.regions[0].start=1e12-beyond.regions[0].length;
    blocked(beyond,{},/超过/);
    const ambiguous=seed();ambiguous.tempos.push({tick:0,bpm:122});
    blocked(ambiguous,{},/冲突节点/);
  });
  it('uses strict half-open note boundaries and tests the final loop before a splice', () => {
    for (const b of [4,8,12]) {
      const p=seed();p.patterns[0].notes.push(newNote(b*q-q/4,75,q/4+1));
      blocked(p,{},/跨过/);
      p.patterns[0].notes.at(-1)!.duration=q/4;
      expect(apply(p).ok).toBe(true);
    }
    const p=seed();p.regions[0].loop=true;p.regions[0].offset=6*q;
    p.patterns[0].length=2*q;p.patterns[0].notes=[newNote(2*q-1,43,2)];
    blocked(p,{},/跨过/);
  });
  it('guards a drum subhit that would sound after the seam even if the trigger ends early', () => {
    const p=seed();p.tracks[0].drumPresetId='kit';p.patterns[0].notes=[newNote(7*q,60,30)];
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'mapping',trigger:60,notes:[
      {id:'hit',midi:59,instrumentId:'harp',offsetBeats:1,durationBeats:.1,velocity:1}]}]}];
    blocked(p,{},/鼓组尾音/);
  });
  it('skips an inactive clipped setup after a first insertion, not an active automation change', () => {
    const p=seed();p.patterns[0].midiEvents=[{id:'program',tick:0,order:0,
      event:{type:'programChange',programNumber:10,channel:2,deltaTime:0}}];
    const first=apply(p).project;
    const next=apply(first,{operation:'remove',start:12*q,end:16*q}).project;
    expect(attacks(next)).toEqual(attacks(p));
  });
});
