import { describe,expect,it } from 'vitest';
import { writeMidi } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { importMidi } from '../src/core/midi-import';
import { projectMultiRoll } from '../src/core/multi-roll';
import { openShapeSource } from '../src/core/note-shape';
import { inspectSustain } from '../src/core/sustain';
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
const inspect=(p:Project,all=false)=>inspectSustain(source(p,all));
const summary=(p:Project,all=false)=>inspect(p,all).held.map(h=>[h.hit.at,h.release,h.span.up?.at,h.repeatAt]);

describe('CC64 pedal inspection without editing the source',()=>{
  it('reads actual SMF order when the first note ends at pedal down, before or after it',()=>{
    for (const before of [true,false]) {
      const off={type:'noteOff' as const,deltaTime:0,channel:2,noteNumber:66,velocity:40};
      const down={type:'controller' as const,deltaTime:0,controllerType:64,value:127,channel:2};
      const smf=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
        {type:'noteOn',deltaTime:0,channel:2,noteNumber:66,velocity:60},
        {...(before?off:down),deltaTime:240},before?down:off,{...down,deltaTime:120,value:0},
        {type:'endOfTrack',meta:true,deltaTime:0},
      ]]}));
      const p=importMidi(smf,'pedal.mid').project,bytes=exportArchivedMidi(p).bytes;
      expect(summary(p)).toEqual(before ? [] : [[0,240,360,undefined]]);
      const r=inspect(openNbsx(saveNbsx(p)));
      expect(r.held.length).toBe(before?0:1);expect(r.uncertain.size).toBe(0);
      expect(exportArchivedMidi(p).bytes).toEqual(bytes);
    }
  });

  it('uses 64..127 on and 0..63 off, never extending a note that ends on pedal up',()=>{
    const p=sample(newNote(0,61,180),newNote(0,62,240),newNote(240,61,360),newNote(0,63,840));
    p.patterns[0].midiEvents=[cc(600,63),cc(120,64),cc(40,1)];
    expect(summary(p)).toEqual([[0,180,600,240],[0,240,600,undefined]]);
    const report=inspect(p);expect(report.count).toBe(3);expect(report.collisions).toBe(1);
    expect(report.spans).toHaveLength(1);expect(report.held[0].span.down.value).toBe(64);
  });

  it('resolves same-channel echoes across an off-screen muted/locked track but not another bus or silent note',()=>{
    const p=sample();second(p,480);
    Object.assign(p.tracks[1],{muted:true,locked:true});
    p.patterns[0].midiEvents=[cc(120,127),cc(960,0)];
    p.patterns[1].notes.push({...newNote(240,61,120),velocity:0});
    expect(inspect(p).others).toBe(0);expect(inspect(p).collisions).toBe(0);
    p.tracks[1].midiChannel=0;
    const snap=structuredClone(p),r=inspect(p);
    expect(r.others).toBe(1);expect(r.collisions).toBe(1);expect(r.held[0].repeatAt).toBe(480);
    expect(r.spans[0].selected).toBe(1);expect(p).toStrictEqual(snap);
  });

  it('uses edited track routing, independent clip offsets, and absolute ticks after window changes',()=>{
    const p=sample(newNote(480,62,240));
    Object.assign(p.regions[0],{start:1920,offset:120,length:960});
    second(p,240,63);
    p.patterns[0].midiEvents=[cc(240,127),cc(1080,0)];
    p.patterns[1].midiEvents=[cc(90,127,7),cc(180,0,8)];
    p.tracks[0].midiChannel=4;p.tracks[1].midiChannel=6;
    expect(summary(p,true)).toEqual([[240,360,420,undefined],[2280,2520,2880,undefined]]);
    const report=inspect(p,true);
    expect(report.channels).toBe(2);
    expect(report.held.map(n=>n.hit.channel)).toEqual([6,4]);
    p.regions[0].midiEndExclusive=true;
    expect(inspect(p,true).incomplete).toBe(1);
  });

  it('honors exact cropped cycles of another track and routes conductor pedals without ownership',()=>{
    const p=sample(newNote(240,61,120),newNote(720,62,120));
    second(p,0,63);p.tracks[1].midiChannel=0;
    p.patterns[1].length=480;p.patterns[1].notes=[];
    p.patterns[1].midiEvents=[cc(420,127),cc(510,0)];
    Object.assign(p.regions[1],{offset:120,length:1200,loop:true});
    expect(summary(p)).toEqual([[240,360,390,undefined],[720,840,870,undefined]]);
    p.patterns[1].midiEvents=[];
    p.tracks[0].midiChannel=3;
    p.midi={schema:1,format:1,sourceAssetId:'original',conductor:[cc(100,127),cc(500,0)]};
    expect(summary(p)).toEqual([[240,360,500,undefined]]);
    expect(inspect(p).spans[0].down.owner).toBeUndefined();
  });

  it('identifies repeated, missing and ambiguous pedal edges rather than guessing the song end',()=>{
    const p=sample();second(p,0,70);p.tracks[1].midiChannel=0;
    p.patterns[0].midiEvents=[cc(0,127),cc(80,110),cc(600,0,18,66)];
    let r=inspect(p);
    expect(r.held[0].span.repeated).toBe(true);expect(r.incomplete).toBe(1);
    expect(r.uncertain.has(0)).toBe(true);expect(r.held[0].span.up).toBeUndefined();
    p.patterns[0].midiEvents=[];p.patterns[1].midiEvents=[cc(240,127),cc(400,0)];
    r=inspect(p);expect(r.uncertain.has(0)).toBe(true);
    p.patterns[1].midiEvents=[cc(80,127),cc(480,0),cc(370,7,19,121)];
    expect(inspect(p).uncertain.has(0)).toBe(true);
  });

  it('does not treat a simultaneous stacked pitch as a later onset; finds a later repetition for both',()=>{
    const p=sample(newNote(0,62,60),newNote(0,62,120),newNote(480,62,120));
    p.patterns[0].midiEvents=[cc(10,127),cc(500,0)];
    expect(summary(p)).toEqual([[0,60,500,480],[0,120,500,480]]);
    p.patterns[0].notes.pop();expect(inspect(p).collisions).toBe(0);
    p.tracks[0].drumPresetId='fixture';expect(()=>inspect(p)).toThrow(/鼓组/);
  });

  it('handles twenty thousand selected releases without expanding the view or writing pedal events',()=>{
    const p=sample();p.patterns[0].length=p.regions[0].length=100000;
    p.patterns[0].notes=Array.from({length:20000},(_,i)=>newNote(4*i,48+i%36,2));
    p.patterns[0].midiEvents=Array.from({length:2000},(_,i)=>cc(40*i,i%2?0:127));
    const r=inspect(p);expect(r.held).toHaveLength(10000);expect(r.spans).toHaveLength(1000);
    expect(r.collisions).toBe(0);
    expect(p.patterns[0].midiEvents).toHaveLength(2000);
  });
});
