import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { projectMultiRoll } from '../src/core/multi-roll';
import { openShapeSource } from '../src/core/note-shape';
import { commitReleases,planReleases,type ReleaseCommand } from '../src/core/note-release';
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
const fixed=(ticks:number):ReleaseCommand=>({kind:'fixed',ticks});
const one=(p:Project,ticks=480)=>planReleases(openShapeSource(p,p.regions[0].id,
  new Set([p.patterns[0].notes[0].id]),editable(p)),fixed(ticks));
const event=(e:StoredMidiEvent['event'],tick:number,order=7)=>({id:'event'+order,event:e,tick,order});
const cc=(tick:number,num=64)=>event({type:'controller',channel:3,deltaTime:0,controllerType:num,value:127},tick);
const wire=(p:Project)=>parseMidi(exportArchivedMidi(p).bytes).tracks.flatMap(t=>{
  let at=0;
  return t.map(({deltaTime,...e})=>[at+=deltaTime,e] as const);
});

describe('multi-region note releases',()=>{
  it('sets duration in absolute cropped regions without moving onsets, aliases or other fields; one undo and NBSX',()=>{
    const p=sample(newNote(0,62),newNote(480,63,100),newNote(960,65,250),newNote(1440,68));
    Object.assign(p.regions[0],{offset:480,start:1920,length:960});
    second(p,480,60);
    p.tempos.push({tick:1440,bpm:133});p.timeSignatures.push({tick:1920,numerator:5,denominator:8});
    p.cycle={start:2,end:2000,enabled:true};
    const before=structuredClone(p), plan=planReleases(source(p,true),fixed(320));
    expect(plan.releaseRows.map(r=>r.at)).toEqual([480,1920,2400]);
    expect([plan.changes.size,plan.longer,plan.shorter]).toEqual([3,3,0]);
    expect(p).toEqual(before);
    const want=structuredClone(p);
    want.patterns[0].notes[1].duration=320;want.patterns[0].notes[2].duration=320;want.patterns[1].notes[0].duration=320;
    const session=new ProjectSession(p),rev=session.revision;
    session.transact({origin:'user',label:'duration'},d=>{commitReleases(d,plan);});
    expect(session.revision).toBe(rev+1);
    const saved=openNbsx(saveNbsx(session.project));
    expect(saved.patterns).toStrictEqual(want.patterns);
    expect(saved.regions).toEqual(want.regions);
    expect(saved.cycle).toEqual(want.cycle);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toStrictEqual(want.patterns);
  });
  it('percentage, latest and playhead work by arrangement ticks, not clip offsets or tempo',()=>{
    const p=sample(newNote(0,60,241),newNote(360,63,240));
    p.regions[0].start=1000;
    second(p,1480,65);p.tempos.push({tick:1390,bpm:151});
    const s=source(p,true);
    expect([...planReleases(s,{kind:'scale',percent:50}).changes.values()]).toEqual([121,120,60]);
    const latest=planReleases(s,{kind:'latest'});
    expect(latest.targetEnd).toBe(1600);
    expect([...latest.changes.values()]).toEqual([600]);
    expect([...planReleases(s,{kind:'playhead',tick:1580}).changes.values()]).toEqual([580,220,100]);
    expect(()=>planReleases(s,{kind:'playhead',tick:1480})).toThrow(/播放头/);
  });
  it('never substitutes a minimum tick, grows clips, or truncates old tails implicitly',()=>{
    const p=sample(newNote(3630,60,1),newNote(3700,65,300));
    const s=source(p);
    for (const ticks of [-1,0,.3,NaN,Infinity,1e12+1]) expect(()=>planReleases(s,fixed(ticks))).toThrow();
    for (const percent of [0,1,40,101.5,401,NaN]) expect(()=>planReleases(s,{kind:'scale',percent})).toThrow();
    expect(()=>planReleases(s,fixed(211))).toThrow(/片段末端/);
    expect(planReleases(s,fixed(210)).shorter).toBe(1);
    expect(()=>planReleases(s,{kind:'playhead',tick:3650.3})).toThrow(/播放头/);
    expect(planReleases(s,{kind:'scale',percent:100}).changes.size).toBe(0);
  });
  it('does not turn zero-length triggers or silent, snare, GM channel 10 or mapped hits into sustained notes',()=>{
    const p=sample(newNote(0,60,0),{...newNote(200,61),velocity:0},{...newNote(400,62),instrumentId:'snare'},newNote(550,65));
    const plan=planReleases(source(p),fixed(320));
    expect([plan.triggers,plan.drums,plan.source.silent,plan.changes.size]).toEqual([1,1,1,1]);
    p.tracks[0].midiChannel=9;expect(planReleases(source(p),fixed(300)).changes.size).toBe(0);
    delete p.tracks[0].midiChannel;p.tracks[0].drumPresetId='kit';
    expect(planReleases(source(p),fixed(300)).changes.size).toBe(0);
  });
  it('blocks stale, altered, locked, hidden, shared and looped sources without partial writes',()=>{
    const p=sample(),plan=one(p);
    expect(()=>commitReleases(structuredClone(p),plan)).toThrow(/变化/);
    expect(()=>commitReleases(p,{...plan,changes:new Map()})).toThrow(/目标已变化/);
    p.tracks[0].locked=true;expect(()=>commitReleases(p,plan)).toThrow(/锁定/);
    p.tracks[0].locked=false;second(p,1000);
    p.arrangementTrackGroups=[{id:'g',name:'hidden',trackIds:p.tracks.map(t=>t.id),collapsed:true}];
    expect(()=>commitReleases(p,plan)).toThrow(/隐藏/);delete p.arrangementTrackGroups;
    p.regions[0].loop=true;expect(()=>commitReleases(p,plan)).toThrow(/循环/);
    p.regions[0].loop=false;p.regions.push({...p.regions[0],id:'alias',start:5000});
    expect(()=>commitReleases(p,plan)).toThrow(/共享/);
    expect(p.patterns[0].notes[0].duration).toBe(240);
  });
  it('checks old as well as new overlaps on the exported output, including muted locked loops and crops',()=>{
    const p=sample(newNote(0,61),newNote(360,61));
    expect(()=>one(p)).toThrow(/重叠/);
    p.patterns[0].notes[1].tick=120;expect(()=>one(p,60)).toThrow(/重叠/);
    p.patterns[0].notes.pop();p.patterns[0].notes[0].tick=1850;second(p);
    p.regions[1].loop=true;p.regions[1].length=5760;
    Object.assign(p.tracks[1],{muted:true,locked:true});
    expect(one(p).changes.size).toBe(1);
    p.tracks[1].midiChannel=0;expect(()=>one(p)).toThrow(/重叠/);
    p.regions[1].loop=false;p.regions[1].offset=120;
    expect(one(p).changes.size).toBe(1);
    p.patterns[1].notes[0].tick=1910;expect(()=>one(p)).toThrow(/重叠/);
  });
  it('proves off-before-on with a binary SMF decoder, rejects inverse order and cross-track seams',()=>{
    const original=sample(newNote(0,61),newNote(480,61)),p=structuredClone(original);
    const out=produce(original,d=>{commitReleases(d,one(original));});
    expect(wire(out).filter(([t])=>t===480).map(([,e])=>e.type)).toEqual(['noteOff','noteOn']);
    p.patterns[0].notes[0].midiSource={onOrder:2,offOrder:9,releaseVelocity:37};
    p.patterns[0].notes[1].midiSource={onOrder:8,offOrder:11,releaseVelocity:0};
    expect(()=>one(p)).toThrow(/次序/);expect(one(p,479).changes.size).toBe(1);
    p.patterns[0].notes.pop();second(p,480);p.tracks[1].midiChannel=0;
    expect(()=>one(p)).toThrow(/次序/);
  });
  it('uses occurrence ordering before raw MIDI order across overlapping source offsets',()=>{
    const p=sample(newNote(0,61));
    p.regions[0].start=480;
    second(p,240,61);
    p.regions[1].trackId=p.tracks[0].id;
    p.patterns[1].notes[0].tick=720;
    // Next onset = 240 + 720 = 960. Its occurrence origin (240) precedes
    // the proposed release origin (480), even with ordinary offOrder.
    expect(()=>one(p)).toThrow(/次序/);
    const shortened=produce(p,d=>{commitReleases(d,one(p,479));});
    expect(wire(shortened).filter(([at])=>at===959||at===960).map(([at,e])=>[at,e.type]))
      .toEqual([[959,'noteOff'],[960,'noteOn']]);
  });
  it('does not guess cross-source SMF note-off buckets or discard release metadata',()=>{
    const p=sample();
    p.midi={schema:1,format:1,sourceAssetId:'original',conductor:[]};
    p.tracks[0].sourceMidiTrack=3;
    p.patterns[0].notes[0].midiSource={onOrder:3,offOrder:8,releaseVelocity:57,offSourceTrack:4};
    expect(()=>one(p)).toThrow(/跨轨/);
    p.patterns[0].notes[0].midiSource.offSourceTrack=3;
    expect(one(p).changes.size).toBe(1);
    p.midi.conductor=[event({type:'pitchBend',deltaTime:0,channel:0,value:20},360)];
    expect(()=>one(p)).toThrow(/控制/);
  });
  it('refuses long sustained/nested and zero-length unisons regardless of source order',()=>{
    const p=sample(newNote(1000,61),newNote(0,61,1300),newNote(100,61,20),newNote(480,61,1));
    expect(()=>one(p)).toThrow(/重叠/);
    for (const n of [newNote(1000,61,0),newNote(1200,61,0)]) {
      const s=sample(n,newNote(1000,61));
      expect(()=>planReleases(source(s),fixed(360))).toThrow(/重叠/);
    }
  });
  it('accounts for controls on cropped, looped and remapped channels; never edits protected source events',()=>{
    const p=sample();second(p,0,70);
    const pt=p.patterns[1],r=p.regions[1];
    pt.midiEvents=[cc(300)];expect(one(p).changes.size).toBe(1);
    p.tracks[1].midiChannel=0;
    for (const tick of [240,300,480]) {pt.midiEvents=[cc(tick)];expect(()=>one(p)).toThrow(/控制/);}
    for (const e of [
      event({type:'pitchBend',channel:1,deltaTime:0,value:81},440),
      event({type:'programChange',channel:3,deltaTime:0,programNumber:8},400),
      event({type:'noteAftertouch',channel:1,deltaTime:0,noteNumber:61,amount:80},350),
      event({type:'noteOff',channel:1,deltaTime:0,noteNumber:61,velocity:1},150),
      event({type:'portPrefix',meta:true,deltaTime:0,port:1},0),
      event({type:'sysEx',deltaTime:0,data:[0x7e,0x7f,9,1,0xf7]},0),
    ]) {pt.midiEvents=[e];expect(()=>one(p)).toThrow(/控制|路由|原始/);}
    pt.midiEvents=[cc(300)];r.length=300;expect(()=>one(p)).toThrow(/控制/);
    r.midiEndExclusive=true;expect(one(p).changes.size).toBe(1);
    r.loop=true;r.length=5760;p.patterns[0].notes[0].tick=1920;
    expect(()=>one(p)).toThrow(/控制/);
    r.length=2e10;expect(()=>one(p)).toThrow(/安全限额/);
  });
  it('preserves source order, release velocity and pedal bytes; warns even if both ends are under pedal',()=>{
    const p=sample(),pt=p.patterns[0];
    Object.assign(pt.notes[0],{midiSource:{onOrder:1,offOrder:8,releaseVelocity:49},pan:.3,detune:13});
    pt.midiEvents=[cc(25)];
    const plan=one(p);
    expect(plan.warnings.join('')).toMatch(/踏板/);
    expect(()=>commitReleases(p,plan)).toThrow(/核对/);
    const out=produce(p,d=>{commitReleases(d,plan,true);});
    const want=wire(p).map(([tick,e])=>[e.type==='noteOff'?480:tick,e]);
    expect(wire(out)).toEqual(want);
    expect(out.patterns[0].notes[0]).toEqual({...pt.notes[0],duration:480});
    expect(out.patterns[0].midiEvents).toEqual(pt.midiEvents);
  });
});
