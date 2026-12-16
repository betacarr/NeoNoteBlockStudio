import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { openShapeSource } from '../src/core/note-shape';
import { projectMultiRoll } from '../src/core/multi-roll';
import { planReleases,commitReleases } from '../src/core/note-release';
import type { LegatoCommand } from '../src/core/legato';
import type { Project,Note } from '../src/core/types';

const n=(id:string,at:number,midi=60,duration=120,instrumentId?:string)=>({
  ...newNote(at,midi,duration),id,...(instrumentId ? {instrumentId} : {})});
function score(...notes:Note[]) {
  const p=createProject();p.patterns[0].notes=notes;return p;
}
const cmd:LegatoCommand={kind:'legato',next:'following',gap:0,reach:960,shorten:false};
function plan(p:Project,opts:Partial<LegatoCommand>={},ids?:string[],multi=false) {
  const primary=p.regions[0].id,visible=new Set(p.tracks.map(t=>t.id));
  const roll=multi ? projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),primary,visible) : undefined;
  const keys=(roll?.pattern ?? p.patterns[0]).notes
    .filter(note=>!ids || ids.includes(roll?.byId.get(note.id)?.original.id ?? note.id)).map(note=>note.id);
  return planReleases(openShapeSource(p,primary,new Set(keys),visible,roll),{...cmd,...opts});
}
function adjacent(p:Project,start:number,notes:Note[],other=false) {
  if(other) p.tracks.push({...newTrack('Another',1),midiChannel:0});
  p.patterns.push({id:'second',name:'B',length:960,notes});
  p.regions.push({id:'region2',patternId:'second',trackId:p.tracks.at(-1)!.id,start,offset:0,length:960,loop:false});
}
function pitches(p:Project) {
  const midi=parseMidi(exportArchivedMidi(p).bytes);
  return midi.tracks.flatMap(t=>{
    let at=0;
    return t.flatMap(e=>{
      at+=e.deltaTime;
      return e.type==='noteOn'||e.type==='noteOff' ? [[at,e.type,e.noteNumber]] : [];
    });
  });
}

describe('Legato in the duration tool',()=>{
  it('treats a chord as one attack group regardless of order, protects long notes and the last chord',()=>{
    const p=score(n('b',0,63,750),n('e',480,65),n('a',0),n('d',480,67),n('c',0,68,480));
    const before=structuredClone(p), result=plan(p);
    expect([...result.changes]).toEqual([['a',480]]);
    expect([result.unchanged,result.longer,result.shorter]).toEqual([1,1,0]);
    expect(result.legato).toEqual({last:2,distant:0,sustained:1,crossed:0});
    const clipped=plan(p,{gap:10,shorten:true});
    expect(Object.fromEntries(clipped.changes)).toEqual({a:470,b:470,c:470});
    expect([clipped.longer,clipped.shorter]).toEqual([1,2]);
    expect(p).toStrictEqual(before);
  });
  it('does not let another track sharing the channel or another instrument in the same pattern steal a successor',()=>{
    const p=score(n('a',0),n('g',120,61,80,'guitar'),n('b',480,64),n('h',840,67,50,'guitar'));
    adjacent(p,240,[n('second-a',0,65),n('second-b',120,63)],true);
    expect(Object.fromEntries(plan(p,{},undefined,true).changes)).toEqual({a:480,g:720});
    expect(Object.fromEntries(plan(p,{gap:10,shorten:true},undefined,true).changes))
      .toEqual({a:470,g:710,'second-a':110});
  });
  it('compares next overall vs selected attack, requires acknowledgement before crossing an unseen note',()=>{
    const p=score(n('a',0),n('b',360,62),n('c',840,65));
    expect([...plan(p,{},['a','c']).changes]).toEqual([['a',360]]);
    const selected=plan(p,{next:'selected'},['a','c']);
    expect([...selected.changes]).toEqual([['a',840]]);
    expect(selected.legato?.crossed).toBe(1);expect(selected.warnings[0]).toMatch(/未选/);
    expect(()=>commitReleases(p,selected)).toThrow(/核对/);
    const out=produce(p,d=>{commitReleases(d,selected,true);});
    expect(out.patterns[0].notes.map(v=>v.duration)).toEqual([840,120,120]);
    expect(pitches(out).filter(row=>row[2]===62)).toEqual([[360,'noteOn',62],[480,'noteOff',62]]);
  });
  it('keeps long rests and validates gap, maximum attack distance and raw modes before writing',()=>{
    const p=score(n('a',0),n('b',1200,62),n('c',1560,65));
    const result=plan(p);
    expect([...result.changes]).toEqual([['b',360]]);expect(result.legato?.distant).toBe(1);
    expect(Object.fromEntries(plan(p,{reach:1200,gap:1}).changes)).toEqual({a:1199,b:359});
    for (const gap of [-1,.5,360,NaN,Infinity,960]) expect(()=>plan(p,{gap})).toThrow(/留白/);
    for (const reach of [-1,.5,0,NaN,Infinity,1e12+1]) expect(()=>plan(p,{reach})).toThrow(/间距/);
    expect(()=>plan(p,{next:'invalid' as 'following'})).toThrow(/参照/);
    expect(()=>plan(p,{shorten:0 as unknown as boolean})).toThrow(/参照/);
  });
  it('refuses same-pitch ambiguity across selected gaps, with locked or muted independent tracks',()=>{
    const p=score(n('a',0),n('b',240,60),n('c',720,62));
    expect(()=>plan(p,{next:'selected'},['a','c'])).toThrow(/同音重叠/);
    p.patterns[0].notes.splice(1,1);
    adjacent(p,480,[n('hidden',0)],true);
    p.tracks[1].locked=true;p.tracks[1].muted=true;
    expect(()=>plan(p)).toThrow(/同音重叠/);
  });
  it('protects a seam in another cropped region and round-trips exact note-off/on order and tempo',()=>{
    const p=score(n('pre',0),n('edge',840,60),n('post',1320,64));
    Object.assign(p.regions[0],{start:1200,length:960,offset:360});
    adjacent(p,2160,[n('next',240),n('final',720,65)]);
    Object.assign(p.regions[1],{offset:240,length:720});
    p.tempos.push({tick:1980,bpm:150});
    const edit=plan(p,{},undefined,true), expected=structuredClone(p);
    expect(Object.fromEntries(edit.changes)).toEqual({edge:480,next:480});
    expected.patterns[0].notes[1].duration=480;
    expected.patterns[1].notes[0].duration=480;
    const session=new ProjectSession(p);
    session.transact({origin:'user',label:'legato'},d=>{commitReleases(d,edit);});
    const out=openNbsx(saveNbsx(session.project));
    expect(out.patterns).toStrictEqual(expected.patterns);expect(out.regions).toEqual(expected.regions);
    expect(out.tempos).toEqual(expected.tempos);
    expect(pitches(out)).toEqual([[1680,'noteOn',60],[2160,'noteOff',60],[2160,'noteOn',60],
      [2640,'noteOff',60],[2640,'noteOn',65],[2760,'noteOff',65]]);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toEqual(expected.patterns);
  });
  it('references an unselected loop occurrence without changing it and rejects editing the loop itself',()=>{
    const p=score(n('a',750,61,80));
    adjacent(p,0,[n('loop',0,64)]);
    Object.assign(p.regions[1],{loop:true,length:2880});
    const result=plan(p);
    expect(Object.fromEntries(result.changes)).toEqual({a:210});
    expect(plan(p,{next:'selected'}).changes.size).toBe(0);
    expect(()=>plan(p,{},undefined,true)).toThrow(/循环/);
    const out=produce(p,d=>{commitReleases(d,result);});
    expect(out.patterns[1]).toStrictEqual(p.patterns[1]);expect(out.regions).toEqual(p.regions);
  });
  it('ignores zero and silent events, explicitly mapped drums and drum timbres as melodic anchors',()=>{
    const p=score(n('a',0),n('trigger',240,68,0),{...n('silent',280,62),velocity:0},
      n('tick',330,64,120,'hat'),n('b',480,65),n('tick2',600,67,120,'hat'));
    const result=plan(p);
    expect(Object.fromEntries(result.changes)).toEqual({a:480});
    expect([result.triggers,result.source.silent,result.drums]).toEqual([1,1,2]);
    p.tracks[0].midiChannel=9;expect(plan(p).changes.size).toBe(0);
    delete p.tracks[0].midiChannel;p.tracks[0].drumPresetId='kit';
    expect(plan(p).changes.size).toBe(0);
  });
  it('cannot grow across an empty gap or a pedal; does not rewrite the unselected reference',()=>{
    const p=score(n('a',240));
    p.regions[0].length=720;adjacent(p,960,[n('b',0,62)]);
    expect(()=>plan(p)).toThrow(/片段末端/);
    p.regions[0].length=960;
    p.patterns[0].midiEvents=[{id:'pedal',order:9,tick:500,event:{type:'controller',deltaTime:0,channel:0,controllerType:64,value:127}}];
    expect(()=>plan(p)).toThrow(/控制/);
    expect(p.patterns[1].notes[0].duration).toBe(120);
  });
  it('matches a simple forward search for sparse selections, long rests, dense chords and interleaved voices',()=>{
    for (const next of ['following','selected'] as const) {
      const p=score();
      const notes=p.patterns[0].notes;
      p.patterns[0].length=p.regions[0].length=100000;
      const ids:string[]=[];
      for(let i=0;i<180;i++) for(let j=0;j<i%5+1;j++) {
        const note=n('n'+i+'-'+j,i*480,50+j+(i%9)*6,60,(i+j)%3 ? 'harp' : 'guitar');
        notes.push(note);if ((i+j)%4!==2) ids.push(note.id);
      }
      // Include two timbres without accidental equal-pitch overlaps across groups.
      const chosen=new Set(ids);
      const want=new Map<string,number>();
      for (const a of notes) if (chosen.has(a.id)) {
        const b=notes.find(v=>v.tick>a.tick && v.instrumentId===a.instrumentId && (next==='following'||chosen.has(v.id)));
        if (b && b.tick-a.tick<=960) want.set(a.id,b.tick-a.tick-1);
      }
      notes.reverse();
      const edit=plan(p,{next,gap:1},ids);
      expect(edit.changes).toEqual(want);
    }
  });
});
