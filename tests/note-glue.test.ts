import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { openShapeSource } from '../src/core/note-shape';
import { projectMultiRoll } from '../src/core/multi-roll';
import { commitArticulation,planArticulation,type ArticulationCommand } from '../src/core/note-articulation';
import type { Note,Project,StoredMidiEvent } from '../src/core/types';

const n=(at:number,midi=60,duration=960)=>newNote(at,midi,duration);
function score(...notes:Note[]) {
  const p=createProject(); p.patterns[0].notes=notes.length ? notes : [n(0)];return p;
}
function add(p:Project,start=0,midi=67) {
  const t=newTrack('Harp',1);
  p.tracks.push(t);
  p.patterns.push({id:'pt2',name:'B',length:1920,notes:[n(0,midi)]});
  p.regions.push({id:'r2',patternId:'pt2',trackId:t.id,start,offset:0,length:1920,loop:false});
}
function source(p:Project,all=false,onlyFirst=false) {
  const primary=p.regions[0].id,visible=new Set(p.tracks.map(t=>t.id));
  const roll=all ? projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),primary,visible) : undefined;
  const ids=(roll?.pattern ?? p.patterns[0]).notes.map(n=>n.id);
  return openShapeSource(p,primary,new Set(onlyFirst ? ids.slice(0,1) : ids),visible,roll);
}
const divide=(pieces=2):ArticulationCommand=>({kind:'divide',pieces});
const step=(ticks:number):ArticulationCommand=>({kind:'step',ticks});
const edit=(p:Project,c=divide())=>planArticulation(source(p),c);
const split=(p:Project,c=divide(),ok=false)=>produce(p,d=>{commitArticulation(d,edit(p,c),ok);});
const event=(tick:number,order=1):StoredMidiEvent=>({id:'e'+tick,tick,order,
  event:{type:'programChange',channel:5,deltaTime:0,programNumber:68}});
function wire(p:Project) {
  return parseMidi(exportArchivedMidi(p).bytes).tracks.flatMap(t=>{
    let at=0;
    return t.flatMap(e=>{
      at+=e.deltaTime;
      return e.type==='noteOn'||e.type==='noteOff' ? [[at,e.type,e.noteNumber,e.velocity]] : [];
    });
  });
}

const glue:ArticulationCommand={kind:'glue'};
const join=(p:Project)=>produce(p,d=>{commitArticulation(d,edit(p,glue));});
const sourceData=(start:number,end:number,velocity=0)=>({onOrder:start,offOrder:end,releaseVelocity:velocity});

describe('exactly adjacent MIDI note glue',()=>{
  it('is a true split inverse for program metadata, source order, release velocity, PPQ and entire MIDI stream',()=>{
    for(const method of [divide(2),divide(7),step(213),{kind:'cut',tick:703} as const]) {
      const p=score({...n(240,60,961),midiSource:sourceData(10,42,77),sourceProgram:5,pan:-.3,detune:8},
        {...n(120,67,931),instrumentId:'guitar'});
      p.patterns[0].midiEvents=[event(0)];
      const before=structuredClone(p);
      const splitScore=split(p,method,true),restored=join(splitScore);
      expect(restored).toStrictEqual(before);
      expect(exportArchivedMidi(restored).bytes).toEqual(exportArchivedMidi(before).bytes);
      expect(p).toStrictEqual(before);
    }
  });
  it('groups by owner and chronological order, preserving gaps, unrelated notes and coincident sounds of different timbres',()=>{
    const a=n(120,60,300),b=n(420,60,240),c=n(660,60,240),d=n(940,60,120);
    const x=n(130,65,480),y=n(610,65,170);
    const p=score(c,y,a,x,b,d);
    const plan=edit(p,glue);
    expect(plan.removed).toBe(3);
    expect(plan.skipped).toBe(1);
    expect(plan.changes.size).toBe(5);
    const out=join(p);
    expect(out.patterns[0].notes).toEqual([{...a,duration:780},{...x,duration:650},d]);
    expect(wire(out)).toEqual([[120,'noteOn',60,102],[130,'noteOn',65,102],[780,'noteOff',65,0],
      [900,'noteOff',60,0],[940,'noteOn',60,102],[1060,'noteOff',60,0]]);
  });
  it('keeps selected IDs valid through a cropped multi-roll edit, save and a single undo/redo',()=>{
    const p=score(n(0,60,480),n(480,60,240),n(720,60,240),n(960,60,480));
    Object.assign(p.regions[0],{start:480,offset:480,length:480});
    add(p,240);
    p.patterns[1].notes=[n(0,67,360),n(360,67,180),n(540,67,120)];
    const plan=planArticulation(source(p,true),glue);
    const session=new ProjectSession(p);
    let ids=new Set<string>();
    session.transact({origin:'user',label:'glue'},d=>{ids=commitArticulation(d,plan);});
    expect(ids.size).toBe(2);
    expect(ids).toEqual(source(session.project,true).ids);
    const doc=openNbsx(saveNbsx(session.project));
    expect(doc.regions).toStrictEqual(p.regions);
    expect(doc.patterns[0].notes.map(n=>[n.tick,n.duration])).toEqual([[0,480],[480,480],[960,480]]);
    expect(doc.patterns[1].notes.map(n=>[n.tick,n.duration])).toEqual([[0,660]]);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toStrictEqual(doc.patterns);
  });
  it('never fills gaps, glues across clips or joins over an unselected note',()=>{
    const p=score(n(0,60,120),n(121,60,120),n(240,65,240));
    add(p,480,65);
    p.regions[1].trackId=p.tracks[0].id;
    expect(planArticulation(source(p,true),glue).removed).toBe(0);
    const q=score(n(0,60,120),n(120,60,120),n(240,60,120));
    const src=openShapeSource(q,q.regions[0].id,new Set([q.patterns[0].notes[0].id,q.patterns[0].notes[2].id]),
      new Set([q.tracks[0].id]));
    expect(planArticulation(src,glue).removed).toBe(0);
  });
  it('refuses the whole edit when an adjacent chain differs in performance or timbre',()=>{
    for (const changed of [{pan:.2},{velocity:.12},{detune:2},{height:4},{sourceProgram:6},{instrumentId:'guitar'}]) {
      const p=score(n(0,62,240),n(240,62,240),n(0,60,240),{...n(240,60,240),...changed});
      const before=structuredClone(p);
      expect(()=>join(p)).toThrow(/属性不同/);
      expect(p).toStrictEqual(before);
    }
  });
  it('checks raw release details and clip boundaries, and does not discard an independent release velocity',()=>{
    const p=score(n(0,60,240),n(240,60,240));
    const [a,b]=p.patterns[0].notes;
    a.midiSource=sourceData(1,3);
    expect(()=>join(p)).toThrow(/来源不同/);
    b.midiSource=sourceData(5,8,64);a.midiSource.releaseVelocity=37;
    expect(()=>join(p)).toThrow(/释放力度/);
    a.midiSource.releaseVelocity=0;a.midiSource.offOrder=6;
    expect(()=>join(p)).toThrow(/收音次序/);
    a.midiSource.offOrder=3;
    p.regions[0].length=400;expect(()=>join(p)).toThrow(/越过片段/);
    p.regions[0].length=480;
    const doc=join(p);expect(doc.patterns[0].notes[0].midiSource).toEqual(sourceData(1,8,64));
  });
  it('blocks a reprogrammed, hidden or pedal-controlled articulation, including exact internal seams',()=>{
    const p=score(n(0,60,240),n(240,60,240));
    for (const tick of [239,240,241]) {
      p.patterns[0].midiEvents=[event(tick)];expect(()=>join(p)).toThrow(/控制/);
    }
    p.patterns[0].midiEvents=[{id:'cc',tick:180,order:7,event:{type:'controller',channel:0,deltaTime:0,controllerType:64,value:127}}];
    expect(()=>join(p)).toThrow(/控制/);
    p.patterns[0].midiEvents=[];
    add(p,210,60);
    Object.assign(p.tracks[1],{locked:true,muted:true,midiChannel:0});
    expect(()=>join(p)).toThrow(/同音重叠/);
  });
  it('rejects mapped drum triggers and shared, looped or locked sources as well as stale previews',()=>{
    const p=score(n(0,60,240),n(240,60,240)),preview=edit(p,glue);
    expect(()=>commitArticulation(structuredClone(p),preview)).toThrow(/工程已变化/);
    expect(()=>commitArticulation(p,{...preview,removed:12})).toThrow(/目标已变化/);
    p.tracks[0].drumPresetId='kit';expect(()=>join(p)).toThrow(/映射鼓组/);
    delete p.tracks[0].drumPresetId;p.tracks[0].locked=true;expect(()=>join(p)).toThrow(/锁定/);
    p.tracks[0].locked=false;p.regions[0].loop=true;expect(()=>join(p)).toThrow(/循环/);
    p.regions[0].loop=false;p.regions.push({...p.regions[0],id:'alias',start:4800});expect(()=>join(p)).toThrow(/共享/);
  });
});
