import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportMidi } from '../src/core/midi';
import { projectMultiRoll } from '../src/core/multi-roll';
import { commitNoteRepeat,planNoteRepeat,type NoteRepeatOptions } from '../src/core/note-repeat';
import { createProject,newNote,newTrack,flattenNotes,renderNoteEvents,validateProject } from '../src/core/project';
import type { Project } from '../src/core/types';

function sample() {
  const p=createProject();
  p.tempos.push({tick:4800,bpm:160});
  p.tracks.push(newTrack('second',1),newTrack('folded',2),newTrack('folded',3));
  p.tracks[2].midiChannel=0;
  p.arrangementTrackGroups=[{id:'g',name:'folder',collapsed:true,trackIds:p.tracks.slice(2).map(t=>t.id)}];
  p.patterns=[
    {id:'p0',name:'Riff',length:15840,notes:[
      {...newNote(120,48),id:'hidden'}, {...newNote(960,60),id:'a',velocity:.38,pan:-.3,detune:8,
        midiSource:{onOrder:2,offOrder:3,releaseVelocity:22}}, {...newNote(960,67),id:'b',muted:true}]},
    {id:'p1',name:'Answer',length:15360,notes:[{...newNote(480,69),id:'c',height:3}]},
    {id:'p2',name:'Untouched',length:15360,notes:[{...newNote(1440,76),id:'d'}]}
  ];
  p.regions=p.patterns.map((pt,i)=>({id:'r'+i,patternId:pt.id,trackId:p.tracks[i].id,
    offset:i===0?480:0,start:i===1?240:0,length:15360,loop:false}));
  p.cycle={start:120,end:2040,enabled:false};
  return validateProject(p);
}
const bars:NoteRepeatOptions={range:'bars',copies:2};
function source(p:Project,names=['a','b','c'],single=false) {
  const {editable,visible}=arrangementTrackVisibility(p);
  const roll=single?undefined:projectMultiRoll(p,new Set(['r0','r1']),'r0',visible)!;
  const ids=roll?new Set([...roll.byId].filter(([,o])=>names.includes(o.original.id)).map(([id])=>id)):new Set(names);
  return {project:p,primaryId:'r0',ids,editable,roll};
}
function repeat(p:Project,opts=bars,names=['a','b','c'],single=false) {
  const plan=planNoteRepeat(source(p,names,single),opts);
  let last=new Set<string>();
  const out=produce(p,d=>{last=commitNoteRepeat(d,plan);});
  return {plan,out,last};
}
describe('repeat selected note events in place',()=>{
  it('uses one time window across several owners, preserves exact source offsets and does not copy the tempo map',()=>{
    const p=sample(),old=structuredClone(p);
    const {plan,out,last}=repeat(p);
    expect(plan).toMatchObject({step:3840,clips:2,count:6,silent:1,first:4320,last:8640});
    expect(p).toEqual(old);
    expect(out.tempos).toBe(p.tempos);
    expect(out.cycle).toBe(p.cycle);
    expect(out.regions).toBe(p.regions);
    expect(out.patterns[2]).toBe(p.patterns[2]);
    expect(out.patterns[0].notes.map(n=>n.tick)).toEqual([120,960,960,4800,4800,8640,8640]);
    expect(out.patterns[1].notes.map(n=>n.tick)).toEqual([480,4320,8160]);
    for(const [i,n] of out.patterns[0].notes.slice(3).entries()) {
      const a=p.patterns[0].notes[1+i%2];
      expect(n).toEqual({...a,id:n.id,tick:a.tick+(1+Math.floor(i/2))*3840});
      expect(n.id).not.toEqual(a.id);
    }
    const reopened=openNbsx(saveNbsx(out));
    expect(reopened.patterns).toEqual(out.patterns);
    const over=source(reopened).roll!;
    expect([...last].map(id=>{
      const item=over.byId.get(id)!;
      return [item.source.region.id,item.original.tick,item.original.midi];
    }).sort()).toEqual([['r0',8640,60],['r0',8640,67],['r1',8160,69]]);
    const active=flattenNotes(reopened);
    expect(active.filter(n=>n.midi===60).map(n=>n.absoluteTick)).toEqual([480,4320,8160]);
    expect(active.some(n=>n.midi===67)).toBe(false);
    const midi=parseMidi(exportMidi(reopened).bytes);
    let tick=0;
    const attacks:number[]=[],releases:number[]=[];
    for(const e of midi.tracks[1]){
      tick+=e.deltaTime;
      if(e.type==='noteOn') attacks.push(tick);
      if(e.type==='noteOff' && e.noteNumber===60) {releases.push(tick);expect(e.velocity).toBe(22);}
    }
    expect(attacks).toEqual([480,480,4320,4320,8160,8160]);
    expect(releases).toEqual([720,4560,8400]);
  });
  it('retains leading and trailing gaps, single-source selection and exact half-open endpoints',()=>{
    const p=sample();
    const cycle=repeat(structuredClone(p),{range:'cycle',copies:3},['a'],true);
    expect(cycle.plan.step).toBe(1920);
    expect([...cycle.last]).toEqual([cycle.out.patterns[0].notes.at(-1)!.id]);
    expect(cycle.out.patterns[0].notes.at(-1)?.tick).toBe(6720);
    p.patterns[1].notes[0].duration=3120;
    expect(repeat(p).plan.step).toBe(3840);
    expect(()=>repeat(p,{range:'cycle',copies:1})).toThrow(/尾音/);
    delete p.cycle;
    expect(()=>repeat(p,{range:'cycle',copies:1})).toThrow(/标尺/);
  });
  it('never reshapes a phrase around a partial bar or shifts the source when meter changes',()=>{
    const p=sample();
    p.timeSignatures.push({tick:4935,numerator:7,denominator:8});
    expect(()=>repeat(p)).toThrow(/拍号/);
    const r=repeat(p,{range:'ticks',ticks:1600,copies:3});
    expect(r.out.timeSignatures).toBe(p.timeSignatures);
    expect(r.out.patterns[0].notes.at(-1)?.tick).toBe(5760);
    expect(r.out.patterns[1].notes.at(-1)?.tick).toBe(5280);
  });
  it('blocks zero, unsafe counts, invalid spans, clip exits and stale snapshots without mutation',()=>{
    for(const copies of [NaN,-1,0,1.5,129,Number.MAX_SAFE_INTEGER]) expect(()=>repeat(sample(),{...bars,copies})).toThrow(/份数/);
    for(const ticks of [-1,0,479,NaN,600.5]) expect(()=>repeat(sample(),{copies:1,range:'ticks',ticks})).toThrow(/整数/);
    const p=sample(),plan=planNoteRepeat(source(p),bars);
    expect(()=>planNoteRepeat({...source(p),overviewCount:249995},bars)).toThrow(/25 万/);
    expect(()=>commitNoteRepeat(structuredClone(p),plan)).toThrow(/工程已/);
    expect(()=>repeat(p,{...bars,copies:4})).toThrow(/边界/);
    p.patterns[1].length=2000;
    expect(()=>repeat(p)).toThrow(/音符源/);
  });
  it('rejects a locked, filtered, linked, cropped or looped member as one transaction',()=>{
    for(const test of ['lock','filter','link','loop','crop']) {
      const p=sample();
      if(test==='lock')p.tracks[1].locked=true;
      if(test==='link')p.regions.push({...p.regions[1],id:'alias',trackId:p.tracks[2].id});
      if(test==='loop')p.regions[1].loop=true;
      const s=test==='crop'?source(p,['a','hidden'],true):source(p);
      if(test==='filter')s.editable.delete(p.tracks[1].id);
      expect(()=>planNoteRepeat(s,bars)).toThrow(/锁定|循环|共享/);
    }
  });
  it('tests the last copy against folded rows, silent notes and hidden tail collisions; rejects all before writing',()=>{
    for(const tick of [8050,8160,8320]) {
      const p=sample();
      p.patterns[2].notes.push({...newNote(tick,60),muted:true});
      const before=structuredClone(p);
      expect(()=>commitNoteRepeat(p,planNoteRepeat(source(p),bars))).toThrow(/同通道/);
      expect(p).toEqual(before);
    }
    const p=sample();
    p.patterns[2].notes.push(newNote(8160,60));
    p.tracks[2].midiChannel=3;
    expect(repeat(p).out.patterns[0].notes).toHaveLength(7);
  });
  it('checks equal-tick release ordering and retains unrelated pre-existing unisons',()=>{
    const p=sample();
    p.patterns[2].notes.push(newNote(1440,76));
    expect(()=>repeat(p,{range:'ticks',copies:1,ticks:240},['a'],true)).toThrow(/收音/);
    delete p.patterns[0].notes[1].midiSource;
    const out=repeat(p,{range:'ticks',copies:2,ticks:240},['a'],true).out;
    expect(flattenNotes(out).filter(n=>n.midi===60).map(n=>n.absoluteTick)).toEqual([480,720,960]);
    const events=parseMidi(exportMidi(out).bytes).tracks[1].filter(e=>(e.type==='noteOn'||e.type==='noteOff')&&e.noteNumber===60);
    expect(events.map(e=>e.type)).toEqual(['noteOn','noteOff','noteOn','noteOff','noteOn','noteOff']);
    p.patterns[0].notes.push(newNote(4800,60));
    expect(()=>repeat(p,bars,['a'],true)).toThrow(/同通道/);
  });
  it('never leaves behind dynamic MIDI messages or confuses a single drum trigger with all its voiced hits',()=>{
    const p=sample();
    p.patterns[2].midiEvents=[{id:'pc',tick:0,order:1,event:{type:'programChange',channel:0,programNumber:1,deltaTime:0}}];
    expect(repeat(structuredClone(p)).plan.count).toBe(6);
    p.patterns[2].midiEvents[0].tick=480;
    expect(()=>repeat(p)).toThrow(/动态 MIDI/);
    delete p.patterns[2].midiEvents;
    p.tracks[1].drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'m',trigger:69,notes:[
      {id:'hit',instrumentId:'snare',midi:64,offsetBeats:.5,durationBeats:2,velocity:.7}]}]}];
    expect(()=>repeat(p,{range:'ticks',copies:1,ticks:960},['c'])).toThrow(/同通道/);
    p.drumPresets[0].mappings[0].notes[0].durationBeats=.125;
    const out=repeat(p,{range:'ticks',copies:2,ticks:960},['c']).out;
    expect(renderNoteEvents(out).notes.filter(n=>n.drumSource).map(n=>n.absoluteTick)).toEqual([1200,2160,3120]);
    expect(out.drumPresets).toBe(p.drumPresets);
  });
});
