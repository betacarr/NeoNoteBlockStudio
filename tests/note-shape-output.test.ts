import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { projectMultiRoll } from '../src/core/multi-roll';
import { openShapeSource,planNoteShape,type ShapePlan } from '../src/core/note-shape';
import { reviewShapeOutput,commitOutputShape } from '../src/core/note-shape-output';
import { releaseTimeline,verifyReleases,verifyTrimmedReleases } from '../src/core/release-safety';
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
const cc=(tick:number,num=64)=>event({type:'controller',channel:3,deltaTime:0,controllerType:num,value:127},tick);
const wire=(p:Project)=>parseMidi(exportArchivedMidi(p).bytes).tracks.flatMap(t=>{
  let at=0;
  return t.map(({deltaTime,...e})=>[at+=deltaTime,e] as const);
});

const repeated=()=>sample(newNote(0,61,1500),newNote(960,61,240));
const trim=(p:Project,gap=8,all=false)=>planNoteShape(source(p,all),{kind:'trim',gap,following:'roll'});
const commit=(p:Project,plan:ShapePlan,accepted=false)=>produce(p,d=>{commitOutputShape(d,plan,accepted);});
const rejected=(p:Project,error:RegExp)=>{
  const before=structuredClone(p),plan=trim(p);
  expect(plan.changes.size).toBeGreaterThan(0);
  expect(()=>reviewShapeOutput(plan)).toThrow(error);
  expect(()=>commit(p,plan,true)).toThrow(error);
  expect(p).toStrictEqual(before);
};

describe('output-aware overlap repair',()=>{
  it('repairs an existing overlap but never weakens ordinary note-length or articulation validation',()=>{
    const p=repeated(),line=releaseTimeline(p,new Set([0])),plan=trim(p),id=p.patterns[0].notes[0].id;
    expect(()=>verifyReleases(p,line,plan.changes)).toThrow(/重叠/);
    expect(verifyTrimmedReleases(p,line,plan.changes)).toBe(false);
    for(const bad of [0,952.5,1500,1501,Infinity])
      expect(()=>verifyTrimmedReleases(p,line,new Map([[id,bad]]))).toThrow(/缩短/);
    expect(reviewShapeOutput(plan)).toEqual([]);
    const after=commit(p,plan);
    expect(after.patterns[0].notes[0].duration).toBe(952);
    expect(after.patterns[0].notes[1]).toEqual(p.patterns[0].notes[1]);
  });

  it('checks only the same output key, even in a folded, muted, locked track outside the roll',()=>{
    const p=repeated();second(p,720);p.tracks.push(newTrack('Folded',2));
    p.arrangementTrackGroups=[{id:'folder',name:'Muted',trackIds:p.tracks.slice(1).map(t=>t.id),collapsed:true}];
    Object.assign(p.tracks[1],{locked:true,muted:true,midiChannel:0,instrumentId:'flute'});
    p.patterns[1].notes[0].duration=1400;
    rejected(p,/通道 1 · MIDI 61 · tick 720/);
    p.tracks[1].midiChannel=1;
    expect(reviewShapeOutput(trim(p))).toEqual([]);
    p.tracks[1].midiChannel=0;p.patterns[1].notes[0].midi=62;
    expect(reviewShapeOutput(trim(p))).toEqual([]);
  });

  it('includes real loop occurrences, not a phantom note before the visible offset',()=>{
    const p=repeated();second(p,480);p.tracks[1].midiChannel=0;
    Object.assign(p.regions[1],{offset:120,length:600});
    p.patterns[1].length=480;
    expect(reviewShapeOutput(trim(p))).toEqual([]);
    p.regions[1].loop=true;
    rejected(p,/tick 840/);
    const plan=trim(p,121);expect(reviewShapeOutput(plan)).toEqual([]);
    expect(commit(p,plan).patterns[1]).toStrictEqual(p.patterns[1]);
  });

  it('retains the one-tick guard at unknown seam order, and never shortens an unseen unison',()=>{
    const p=repeated();second(p,952);p.tracks[1].midiChannel=0;
    rejected(p,/顺序不明/);
    expect(reviewShapeOutput(trim(p,9))).toEqual([]);
    p.regions[1].start=0;p.patterns[1].notes[0].duration=0;rejected(p,/重叠/);
    p.regions[1].start=140;
    Object.assign(p.regions[0],{start:360});p.patterns[1].notes[0].duration=2000;
    rejected(p,/重叠/);
  });

  it('uses the newly shortened ends of *all* edited notes and real track channels for a repeated passage',()=>{
    const p=repeated();second(p,0,63);
    p.tracks[1].midiChannel=0;
    p.patterns[0].notes.push(newNote(1920,61,700),newNote(2880,61,240));
    p.patterns[0].notes[1].duration=1450;
    p.patterns[1].notes=[newNote(120,63,1200),newNote(600,63,240)];
    const plan=trim(p,8,true),before=structuredClone(p);
    expect(plan.changes.size).toBe(3);expect([...plan.changes.keys()].every(id=>id.startsWith('roll:'))).toBe(true);
    const session=new ProjectSession(p),rev=session.revision;
    session.transact({origin:'user',label:'Fix'},d=>{commitOutputShape(d,plan);});
    expect(session.revision).toBe(rev+1);
    const saved=openNbsx(saveNbsx(session.project));
    expect(saved.patterns.map(pt=>pt.notes.map(n=>n.duration))).toEqual([[952,952,700,240],[472,240]]);
    session.undo();expect(session.project).toStrictEqual(before);
    session.redo();expect(session.project.patterns).toEqual(saved.patterns);
  });

  it('does not edit through a key-specific raw event, system route, archived cross-track release, or control crossing',()=>{
    const p=repeated();p.midi={schema:1,format:1,sourceAssetId:'original',conductor:[]};
    p.tracks[0].sourceMidiTrack=1;
    const n=p.patterns[0].notes[0];
    n.midiSource={onOrder:2,offOrder:9,offSourceTrack:2,releaseVelocity:56};rejected(p,/跨轨/);
    n.midiSource.offSourceTrack=1;
    p.midi.conductor=[event({type:'noteOn',deltaTime:0,channel:0,noteNumber:61,velocity:26},1700)];
    rejected(p,/原始同音/);
    p.midi.conductor=[event({type:'sysEx',deltaTime:0,data:[12]},240)];rejected(p,/系统消息/);
    p.midi.conductor=[event({type:'pitchBend',deltaTime:0,channel:0,value:90},952)];rejected(p,/控制/);
    p.patterns[0].midiEvents=[cc(1500,1)];p.midi.conductor=[];rejected(p,/控制/);
  });

  it('changes the intended SMF release tick only; keeps pedal, source ordering and velocities after explicit acknowledgement',()=>{
    const p=repeated();p.patterns[0].midiEvents=[cc(0)];
    p.patterns[0].notes[0].midiSource={onOrder:8,offOrder:11,releaseVelocity:67};
    const plan=trim(p);
    expect(reviewShapeOutput(plan)).toEqual([expect.stringMatching(/踏板/)]);
    expect(()=>commit(p,plan)).toThrow(/核对/);
    const result=commit(p,plan,true);
    const want=wire(p).map(([at,e])=>[e.type==='noteOff'&&at===1500?952:at,e]).sort((a,b)=>Number(a[0])-Number(b[0]));
    expect(wire(result)).toEqual(want);
    expect(wire(result).some(([at,e])=>at===952 && e.type==='noteOff' && e.velocity===67)).toBe(true);
  });

  it('never uses an unverified selected-only boundary skipping an earlier note; catches stale or foreign changes',()=>{
    const p=repeated();p.patterns[0].notes.push(newNote(600,61,960));
    const ids=new Set(p.patterns[0].notes.slice(0,2).map(n=>n.id));
    const s=openShapeSource(p,p.regions[0].id,ids,editable(p));
    const skip=planNoteShape(s,{kind:'trim',gap:8,following:'selected'});
    expect(()=>commit(p,skip,true)).toThrow(/重叠/);
    const valid=planNoteShape(s,{kind:'trim',gap:8,following:'roll'});
    expect(reviewShapeOutput(valid)).toEqual([]);
    expect(()=>commit(structuredClone(p),valid)).toThrow(/变化/);
    const bad={...valid,changes:new Map([[p.patterns[0].notes[0].id,593]])};
    expect(()=>commit(p,bad,true)).toThrow(/目标已变化/);
    const extra={...valid,changes:new Map([[p.patterns[0].notes[2].id,240]])};
    expect(()=>reviewShapeOutput(extra)).toThrow(/选区/);
  });
});
