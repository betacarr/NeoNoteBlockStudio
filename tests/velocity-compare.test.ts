import { it,describe,expect } from 'vitest';
import { produce } from 'immer';
import { monitorNoteEvents } from '../src/audio/backends/instrument';
import { planPhraseAudition, type PhraseSource } from '../src/audio/phrase-audition';
import { commitOutputShape } from '../src/core/note-shape-output';
import { openShapeSource, planNoteShape, type ShapeCommand } from '../src/core/note-shape';
import { createDefaultDelay } from '../src/core/delay';
import { createProject,newNote,newTrack } from '../src/core/project';
import { projectMultiRoll } from '../src/core/multi-roll';
import type { Project } from '../src/core/types';

function score() {
  const p=createProject();
  p.tracks[0].pan=-.3;p.tracks[0].volume=.7;
  p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',timeUnit:'seconds',
    interval:.75,tail:1.5,panAmount:.6,panMode:'right-left'};
  p.tracks.push(newTrack('B',1,'harp'),{...newTrack('Solo',2),solo:true});
  p.tempos=[{tick:0,bpm:120},{tick:1440,bpm:60}];
  p.patterns[0].notes=[{...newNote(960,59),velocity:.3,pan:.1},{...newNote(1920,65),velocity:.9,muted:true}];
  p.patterns.push({id:'p2',name:'B',length:3840,notes:[{...newNote(0,53),velocity:.7},{...newNote(480,63),velocity:.8},
    {...newNote(720,65),velocity:0}]});
  p.regions.push({id:'r2',trackId:p.tracks[1].id,patternId:'p2',start:1800,offset:240,length:1920,loop:false});
  return p;
}
function select(p:Project) {
  const visible=new Set(p.tracks.map(t=>t.id)),primaryId=p.regions[0].id;
  const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),primaryId,visible)!;
  const ids=new Set(roll.byId.keys());
  const source:PhraseSource={project:p,visible,selection:{kind:'notes',primaryId,ids,roll}};
  return {source,primaryId,roll,ids,visible};
}
function read(preview:Project) {
  return monitorNoteEvents(preview).notes.map(n=>[n.trackId,n.absoluteTick,n.midi,n.duration,n.gain,n.effectivePan]);
}
const commands:ShapeCommand[]=[
  {kind:'dynamics',pivot:.64,lower:.1,upper:.75,ratio:.5},
  {kind:'ramp',curve:'linear',start:.1,end:-.05},
  {kind:'contour',points:[{tick:960,delta:.2},{tick:1920,delta:-.3},{tick:2040,delta:-.4}]},
];

describe('Velocity A/B comparison',()=>{
  it.each(commands)('matches the same selection after committing $kind without changing the score',command=>{
    const p=score(),before=structuredClone(p),{source,primaryId,ids,visible,roll}=select(p);
    const plan=planNoteShape(openShapeSource(p,primaryId,ids,visible,roll),command);
    const a=planPhraseAudition(source),b=planPhraseAudition(source,false,false,plan.changes);
    expect(a.voices).toBe(4);expect(b.voices).toBe(4);
    expect(a.zero).toBe(1);expect(a.muted).toBe(1);
    expect(b.preview.tempos).toEqual([{tick:0,bpm:120},{tick:480,bpm:60}]);
    expect(b.preview.tempos).toEqual(a.preview.tempos);
    const timing=(s:Project)=>read(s).map(([t,start,pitch,dur,,pan])=>[t,start,pitch,dur,pan]);
    expect(timing(a.preview)).toEqual(timing(b.preview));
    expect(read(a.preview)).not.toEqual(read(b.preview));
    expect(p).toEqual(before);
    const after=produce(p,d=>{commitOutputShape(d,plan);});
    expect(read(b.preview)).toEqual(read(planPhraseAudition(select(after).source).preview));
    expect(read(planPhraseAudition(source).preview)).toEqual(read(a.preview));
    expect(p).toEqual(before);
  });
  it('never treats a source id as a multi-roll occurrence or changes a true zero',()=>{
    const p=score(),s=select(p);
    for (const levels of [
      new Map([[p.patterns[0].notes[0].id,.4]]),
      new Map([[[...s.roll.byId].find(([,n])=>n.original.velocity===0)![0],.4]])
    ]) expect(()=>planPhraseAudition(s.source,false,false,levels)).toThrow(/变化|无效/);
    expect(()=>planPhraseAudition({...s.source,selection:{kind:'clips',regions:new Set([s.primaryId]),audio:new Set()}},false,false,new Map())).toThrow(/卷帘/);
  });
  it('preserves exact single-note targeting, including the muted note and invalid values',()=>{
    const p=score(),id=p.patterns[0].notes[0].id;
    const source:PhraseSource={project:p,visible:new Set([p.tracks[0].id]),selection:{kind:'notes',
      ids:new Set([id]),primaryId:p.regions[0].id}};
    for(const value of [0,-1,1.1,Infinity,NaN]) expect(()=>planPhraseAudition(source,false,false,new Map([[id,value]]))).toThrow(/无效/);
    const preview=planPhraseAudition(source,false,false,new Map([[id,.64]])).preview;
    expect(preview.patterns[0].notes[0].velocity).toBe(.64);
    expect(preview.tracks[0].volume).toBe(.7);
    expect(p.patterns[0].notes[0].velocity).toBe(.3);
    expect(p.patterns[0].notes[1].muted).toBe(true);
  });
});
