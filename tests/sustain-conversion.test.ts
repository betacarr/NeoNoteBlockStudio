import { describe,expect,it } from 'vitest';
import { parseMidi,writeMidi,type MidiEvent } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { importMidi } from '../src/core/midi-import';
import { projectMultiRoll } from '../src/core/multi-roll';
import { openShapeSource } from '../src/core/note-shape';
import { inspectSustain } from '../src/core/sustain';
import { commitSustain,planSustain,type SustainPlan } from '../src/core/sustain-conversion';
import { ProjectSession } from '../src/core/session/session';
import { produce } from 'immer';
import type { Note,Project,StoredMidiEvent } from '../src/core/types';

function sample(...notes:Note[]) {
  const p=createProject();
  p.patterns[0].notes=notes.length ? notes : [newNote(0,61,240)];
  return p;
}
function second(p:Project,at=0,midi=61) {
  const track=newTrack('Second',1);
  p.tracks.push(track);
  p.patterns.push({id:'pt2',name:'B',length:1920,notes:[newNote(0,midi,120)]});
  p.regions.push({id:'r2',patternId:'pt2',trackId:track.id,start:at,offset:0,length:1920,loop:false});
}
const editable=(p:Project)=>new Set(p.tracks.map(t=>t.id));
function source(p:Project,all=false) {
  const id=p.regions[0].id;
  const roll=all ? projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),id,editable(p)) : undefined;
  return openShapeSource(p,id,new Set((roll?.pattern ?? p.patterns[0]).notes.map(n=>n.id)),editable(p),roll);
}
const event=(e:StoredMidiEvent['event'],tick:number,order=7)=>({id:'event'+order,event:e,tick,order});
const cc=(tick:number,value:number,order=tick,num=64)=>event({type:'controller',channel:3,deltaTime:0,controllerType:num,value},tick,order);
function fixture() {
  const p=sample(newNote(0,61,240),newNote(120,64,360));
  p.patterns[0].midiEvents=[cc(100,127),cc(840,0)];
  return p;
}
const plan=(p:Project,all=false)=>planSustain(inspectSustain(source(p,all)));
const apply=(p:Project,write:SustainPlan,accepted=true)=>produce(p,d=>commitSustain(d,write,accepted));

// Independent evaluator for a single, binary-damper MIDI stream. A note
// released under the pedal stays sounding until the first subsequent up.
function heard(p:Project) {
  const wire=parseMidi(exportArchivedMidi(p).bytes);
  const out:string[]=[],rest:unknown[]=[];
  const notes=new Map<number,{at:number;vel:number}>(), held:number[]=[];
  let pedal=false;
  for (const track of wire.tracks) {
    let at=0;
    for (const {deltaTime,...e} of track) {
      at+=deltaTime;
      if (e.type==='noteOn') {
        notes.set(e.noteNumber,{at,vel:e.velocity});
      } else if (e.type==='noteOff') {
        const n=notes.get(e.noteNumber)!;
        out.push([e.noteNumber,n.at,n.vel,e.velocity,pedal?'held':at].join(':'));
        if (pedal) held.push(out.length-1);
      } else if (e.type==='controller' && e.controllerType===64) {
        pedal=e.value>=64;
        if (!pedal) for (const i of held.splice(0)) out[i]=out[i].replace(':held',':'+at);
      } else rest.push([at,e]);
    }
  }
  return {notes:out.sort(),rest};
}
function imported(){
  const events:MidiEvent[]=[
    {type:'programChange',deltaTime:0,channel:1,programNumber:0},
    {type:'controller',deltaTime:0,channel:1,controllerType:1,value:70},
    {type:'noteOn',deltaTime:0,channel:1,noteNumber:61,velocity:97},
    {type:'controller',deltaTime:100,channel:1,controllerType:64,value:127},
    {type:'noteOn',deltaTime:20,channel:1,noteNumber:64,velocity:108},
    {type:'noteOff',deltaTime:120,channel:1,noteNumber:61,velocity:47},
    {type:'noteOff',deltaTime:240,channel:1,noteNumber:64,velocity:69},
    {type:'controller',deltaTime:360,channel:1,controllerType:64,value:0},
    {type:'noteOn',deltaTime:120,channel:1,noteNumber:67,velocity:84},
    {type:'noteOff',deltaTime:120,channel:1,noteNumber:67,velocity:23},
    {type:'controller',deltaTime:0,channel:1,controllerType:64,value:127},
    {type:'controller',deltaTime:120,channel:1,controllerType:64,value:0},
    {type:'endOfTrack',meta:true,deltaTime:0},
  ];
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:960},tracks:[events]}));
  return importMidi(bytes,'real-cc64.mid').project;
}

describe('pedal conversion without disturbing other voices',()=>{
  it('imports a real SMF, removes exactly its relevant CC64 pair and keeps original asset and effective releases after save/reopen',()=>{
    const p=imported(),before=structuredClone(p),write=plan(p),session=new ProjectSession(p);
    expect(write.changes.size).toBe(2);expect(write.pedalEvents.size).toBe(2);
    expect(()=>apply(p,write,false)).toThrow(/确认/);
    const revision=session.revision;
    session.transact({label:'Pedal',origin:'user'},draft=>commitSustain(draft,write,true));
    expect(session.revision).toBe(revision+1);
    const result=openNbsx(saveNbsx(session.project));
    expect(result.assets).toEqual(before.assets);
    expect(result.midi).toEqual(before.midi);
    expect(result.patterns[0].midiEvents).toEqual(before.patterns[0].midiEvents!.filter(e=>!write.pedalEvents.has(e.id)));
    expect(result.patterns[0].notes).toEqual(before.patterns[0].notes.map((n,i)=>({...n,duration:[840,720,120][i]})));
    expect(heard(before).notes).toEqual(['61:0:97:47:840','64:120:108:69:840','67:960:84:23:1080']);
    expect(heard(result)).toStrictEqual(heard(before));
    expect(()=>plan(result)).toThrow(/没有/);
    session.undo();expect(session.project).toStrictEqual(before);
    session.redo();expect(session.project.patterns).toEqual(result.patterns);
  });

  it('converts two independent, complete selected regions at absolute offsets in one transaction',()=>{
    const p=fixture();second(p,1920,66);
    p.patterns[1].midiEvents=[cc(30,127,3),cc(180,0,4)];
    const out=apply(p,plan(p,true));
    expect(out.patterns.map(pt=>pt.notes.map(n=>n.duration))).toEqual([[840,720],[180]]);
    expect(out.patterns.map(pt=>pt.midiEvents)).toEqual([[],[]]);
    expect(out.regions).toBe(p.regions);
    expect(out.tracks).toBe(p.tracks);
  });

  it('refuses a partial chord and the same bus on a hidden, locked, muted, unselected voice',()=>{
    const p=fixture(),first=p.patterns[0].notes[0].id;
    const s=openShapeSource(p,p.regions[0].id,new Set([first]),editable(p));
    expect(()=>planSustain(inspectSustain(s))).toThrow(/选全/);
    second(p,320,70);Object.assign(p.tracks[1],{midiChannel:0,muted:true,locked:true});
    expect(()=>plan(p)).toThrow(/选全/);
    p.tracks[1].midiChannel=1;
    expect(apply(p,plan(p)).patterns[1]).toBe(p.patterns[1]);
  });

  it('blocks malformed, partial-pressure, repeated, crossed and system-owned pedal pairs',()=>{
    const p=fixture(),pt=p.patterns[0];
    pt.midiEvents=[cc(60,127)];expect(()=>plan(p)).toThrow(/缺少/);
    pt.midiEvents=[cc(60,80),cc(900,0)];expect(()=>plan(p)).toThrow(/半踏/);
    pt.midiEvents=[cc(60,127),cc(900,32)];expect(()=>plan(p)).toThrow(/半踏/);
    pt.midiEvents=[cc(60,127),cc(360,127),cc(880,0)];expect(()=>plan(p)).toThrow(/重复/);
    pt.midiEvents=[cc(60,127),cc(900,0),cc(900,127,901)];expect(()=>plan(p)).toThrow(/同刻切换/);
    pt.midiEvents=[cc(60,127),cc(900,0),cc(200,127,202,66)];expect(()=>plan(p)).toThrow(/歧义/);
    second(p,120,70);p.tracks[1].midiChannel=0;p.patterns[1].notes=[];
    pt.midiEvents=[cc(30,127)];p.patterns[1].midiEvents=[cc(480,0)];
    expect(()=>plan(p)).toThrow(/独立片段/);
    pt.midiEvents=[];p.patterns[1].midiEvents=[];
    p.tracks[0].midiChannel=3;
    p.midi={schema:1,format:1,sourceAssetId:'origin',conductor:[cc(10,127),cc(600,0)]};
    expect(()=>plan(p)).toThrow(/独立片段/);
  });

  it('never converts cropped, looped, shared or protected owners or notes with sampler-specific releases',()=>{
    const p=fixture(),r=p.regions[0];
    r.length--;expect(()=>plan(p)).toThrow(/未裁剪/);
    r.length++;r.loop=true;expect(()=>plan(p)).toThrow(/循环/);r.loop=false;
    p.regions.push({...r,id:'another'});expect(()=>plan(p)).toThrow(/共享/);p.regions.pop();
    p.tracks[0].locked=true;expect(()=>plan(p)).toThrow(/锁定/);p.tracks[0].locked=false;
    p.tracks[0].midiChannel=9;expect(()=>plan(p)).toThrow(/打击乐/);p.tracks[0].midiChannel=0;
    p.patterns[0].notes[1].duration=0;expect(()=>plan(p)).toThrow(/零时值/);
  });

  it('rejects an attack before the release; checks both original pedal-up and new note-off order at equality',()=>{
    const p=fixture();p.patterns[0].midiEvents=[cc(100,127,0),cc(840,0,8)];
    const n={...newNote(600,61,960),midiSource:{onOrder:6,offOrder:15,releaseVelocity:0}};
    p.patterns[0].notes.push(n);expect(()=>plan(p)).toThrow(/重触/);
    n.tick=840;expect(()=>plan(p)).toThrow(/松开在前/);
    n.midiSource.onOrder=9;
    expect(plan(p).changes.size).toBe(2);
    p.patterns[0].notes[0].midiSource={onOrder:1,offOrder:10,releaseVelocity:0};
    expect(()=>plan(p)).toThrow(/次序/);
  });

  it('blocks every affected lane together if a raw release or expression on one channel cannot be preserved',()=>{
    const p=fixture();second(p,1920,66);
    const pt=p.patterns[1],span=[cc(30,127,3),cc(180,0,4)];
    pt.midiEvents=[...span,cc(140,88,5,11)];
    const before=structuredClone(p);
    expect(()=>plan(p,true)).toThrow(/控制/);expect(p).toEqual(before);
    pt.midiEvents=[...span,event({type:'noteOff',channel:6,noteNumber:77,deltaTime:0,velocity:0},160)];
    expect(()=>plan(p,true)).toThrow(/未能配对/);
    expect(plan(p).changes.size).toBe(2);
  });

  it('preserves effective MIDI timings on 500 independent four-voice pedal phrases',()=>{
    const p=sample(),pt=p.patterns[0];
    pt.length=p.regions[0].length=500*960;
    pt.notes=[];pt.midiEvents=[];
    let seed=943;
    const random=(n:number)=>{seed=seed*16807%2147483647;return seed%n;};
    for(let i=0;i<500;i++) {
      const at=i*960;
      pt.midiEvents.push(cc(at+120,127),cc(at+840,0));
      for(let j=0;j<4;j++) {
        const start=at+random(100);
        pt.notes.push({...newNote(start,60+j,180+random(480)),velocity:(1+random(125))/127});
      }
      pt.notes.push(newNote(at+850,60,66));
    }
    const write=plan(p),result=apply(p,write);
    expect(write.changes.size).toBe(2000);
    expect(result.patterns[0].midiEvents).toEqual([]);
    expect(heard(result)).toEqual(heard(p));
  });

  it('rechecks stale, missing, or forged event IDs and durations before the only write',()=>{
    const p=fixture(),write=plan(p),before=structuredClone(p);
    expect(()=>apply(structuredClone(p),write)).toThrow(/已变化/);
    expect(()=>apply(p,{...write,pedalEvents:new Set(['x','y'])})).toThrow(/已变化/);
    expect(()=>apply(p,{...write,changes:new Map([[p.patterns[0].notes[0].id,1]])})).toThrow(/已变化/);
    expect(p).toStrictEqual(before);
  });
});
