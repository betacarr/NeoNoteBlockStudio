import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject, newNote, newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx,saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { openShapeSource } from '../src/core/note-shape';
import { projectMultiRoll } from '../src/core/multi-roll';
import { commitStrum,planStrum,type StrumCommand } from '../src/core/chord-strum';
import type { Project,StoredMidiEvent } from '../src/core/types';

const defaultCmd:StrumCommand={direction:'alternate',spacing:8,ticks:20,includePairs:false,holdEnd:false};
const chord=(tick:number,pitches=[60,64,67],duration=240)=>pitches.map(n=>newNote(tick,n,duration));
const fixture=()=>{const p=createProject();p.patterns[0].notes=chord(0);return p;};
const source=(p:Project,ids=new Set(p.patterns[0].notes.map(n=>n.id)))=>
  openShapeSource(p,p.regions[0].id,ids,new Set(p.tracks.map(t=>t.id)));
const multi=(p:Project,primary=0)=>{
  const visible=new Set(p.tracks.map(t=>t.id)),id=p.regions[primary].id;
  const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),id,visible)!;
  return openShapeSource(p,id,new Set(roll.byId.keys()),visible,roll);
};
const run=(p:Project,cmd:Partial<StrumCommand>={},s=source(p))=>planStrum(s,{...defaultCmd,...cmd});
const apply=(p:Project,cmd:Partial<StrumCommand>={},s=source(p))=>produce(p,d=>{commitStrum(d,run(p,cmd,s));});
const add=(p:Project,offset=0,start=0,same=false)=>{
  if (!same) p.tracks.push(newTrack('Backup',1));
  const id='b'+p.regions.length;
  p.patterns.push({id,notes:chord(offset),length:1920,name:id});
  p.regions.push({id:id+'r',patternId:id,trackId:p.tracks.at(-1)!.id,start,offset,length:1920,loop:false});
};
const msg=(tick:number,order=1,event:StoredMidiEvent['event']={type:'controller',channel:15,controllerType:11,deltaTime:0,value:88})=>
  ({id:'cc'+order,order,tick,event});

describe('selection-only chord strumming',()=>{
  it('alternates in musical order; unison layers stay together, singles and dyads do not consume a stroke',()=>{
    const p=fixture(),pt=p.patterns[0];
    pt.notes=[...chord(1920,[72,55,64]),newNote(800,45),...chord(960,[52,55]),...chord(0,[64,60,67,64])];
    const plan=run(p);
    expect([plan.strokes,plan.doubles,plan.solos,plan.changes.size,plan.maxDelay]).toEqual([2,1,3,5,240]);
    const after=apply(p);
    expect(after.patterns[0].notes.map(n=>n.tick)).toEqual([1920,2160,2040,800,960,960,120,0,240,120]);
    expect(after.patterns[0].notes.map(({tick,...n})=>n)).toEqual(pt.notes.map(({tick,...n})=>n));
    expect(apply(p,{includePairs:true}).patterns[0].notes.slice(0,6).map(n=>n.tick)).toEqual([2160,1920,2040,800,1080,960]);
  });
  it('never creates chords from different clips or timbres, independent of the primary region',()=>{
    const p=fixture(); add(p,125,0,true); add(p,0,960);
    p.patterns[0].notes=chord(0,[60,61]);
    p.patterns[1].notes=[newNote(125,68),{...newNote(125,69),instrumentId:'flute'}];
    const a=run(p,{},multi(p)), b=run(p,{},multi(p,2));
    expect([a.strokes,a.solos]).toEqual([1,4]);
    expect(a.changes).toEqual(b.changes);
    expect(a.examples[0].notes.map(n=>n.pitch)).toEqual([60,64,67]);
    expect(apply(p,{},multi(p)).patterns.slice(0,2)).toEqual(p.patterns.slice(0,2));
  });
  it('shares direction for concurrent same-track chords and resumes in the next clip without interleaving pitches',()=>{
    const p=fixture(); add(p,55,0,true); add(p,72,960,true);
    p.patterns[1].notes=chord(55,[72,76,79]);
    const plan=run(p,{},multi(p));
    expect(plan.examples.map(e=>e.notes.map(n=>n.pitch))).toEqual([[72,76,79],[60,64,67],[67,64,60]]);
    expect(apply(p,{},multi(p)).patterns.map(pt=>pt.notes.map(n=>n.tick))).toEqual([[0,120,240],[55,175,295],[312,192,72]]);
  });
  it('excludes muted notes, pitched single mutes, explicit GM10, mapped kits and percussion',()=>{
    const p=fixture(); add(p);p.tracks[1].midiChannel=9;
    p.patterns[0].notes.push({...newNote(0,63),velocity:0},...chord(0,[41,38,36]).map(n=>({...n,instrumentId:'hat'})),newNote(480,40));
    const plan=run(p,{},multi(p));
    expect([plan.drums,plan.solos,plan.strokes,plan.source.silent]).toEqual([6,1,1,1]);
    const out=apply(p,{},multi(p));
    expect(out.patterns[1]).toEqual(p.patterns[1]);
    expect(out.patterns[0].notes.slice(3)).toEqual(p.patterns[0].notes.slice(3));
    const mapped=structuredClone(p);
    mapped.tracks[1].midiChannel=2;mapped.tracks[1].drumPresetId='kit';
    expect(run(mapped,{},multi(mapped)).drums).toBe(6);
  });
  it('keeps a crop phase at nondivisible PPQ and counts NBS collisions of custom tick intervals',()=>{
    const p=fixture();p.ppq=101;p.regions[0].start=3;p.regions[0].offset=17;
    p.patterns[0].notes=[newNote(10,61),...chord(27,[45,48,52,55,60,64])];
    const ids=new Set(p.patterns[0].notes.slice(1).map(n=>n.id));
    for (const spacing of [8,12] as const) {
      const after=apply(p,{spacing},source(p,ids));
      expect(after.patterns[0].notes[0]).toEqual(p.patterns[0].notes[0]);
      expect(after.patterns[0].notes.slice(1).map(n=>Math.floor((n.tick-14)*spacing/101))).toEqual([1,2,3,4,5,6]);
    }
    const fine=run(p,{spacing:'ticks',ticks:1},source(p,ids));
    expect([fine.collisions8,fine.collisions12]).toEqual([5,4]);
    p.ppq=3;
    expect(()=>run(p,{spacing:12},source(p,ids))).toThrow(/分辨率/);
  });
  it('supports two explicit release policies and one undo, save, reopen and redo',()=>{
    const p=fixture();p.patterns[0].notes=chord(0,[64,60,67],480);
    const plan=run(p,{direction:'down',spacing:12,holdEnd:true}),session=new ProjectSession(p);
    const at=session.revision;
    session.transact({origin:'user',label:'strum'},d=>{commitStrum(d,plan);});
    const saved=openNbsx(saveNbsx(session.project));
    expect(session.revision).toBe(at+1);
    expect(saved.patterns[0].notes.map(n=>[n.tick,n.duration])).toEqual([[80,400],[160,320],[0,480]]);
    expect(saved.regions).toEqual(p.regions);
    session.undo(); expect(session.project).toStrictEqual(p);
    session.redo(); expect(session.project.patterns).toEqual(saved.patterns);
  });
  it('does not consume excluded notes or partially write into a hidden, cropped, locked, looped or shared source',()=>{
    const p=fixture(),pt=p.patterns[0];pt.notes.push(newNote(0,70));
    const ids=new Set(pt.notes.slice(0,3).map(n=>n.id));
    const copy=structuredClone(p);
    expect(apply(copy,{},source(copy,ids)).patterns[0].notes[3]).toEqual(pt.notes[3]);
    expect(()=>openShapeSource(p,p.regions[0].id,ids,new Set())).toThrow(/隐藏/);
    p.tracks[0].locked=true;expect(()=>source(p)).toThrow(/锁定/);
    p.tracks[0].locked=false;p.regions[0].offset=1;expect(()=>source(p)).toThrow(/裁剪/);
    p.regions[0].offset=0;p.regions[0].loop=true;expect(()=>source(p)).toThrow(/循环/);
    p.regions[0].loop=false;p.regions.push({...p.regions[0],id:'alias'});expect(()=>source(p)).toThrow(/共享/);
  });
  it('rejects boundary/tail drift, too short held notes and overtaking even a single unselected attack in a different clip',()=>{
    const p=fixture();p.regions[0].length=240;expect(()=>run(p,{holdEnd:true})).toThrow(/起音会越过/);
    p.regions[0].length=400;expect(()=>run(p)).toThrow(/尾音会/);
    expect(()=>run(p,{holdEnd:true})).toThrow(/超过原时值/);
    p.regions[0].length=960; add(p,0,200,true);p.patterns[1].notes=[newNote(0,74)];
    expect(()=>run(p)).toThrow(/下一次起音/);
    expect(run(p,{spacing:12}).strokes).toBe(1);
  });
  it('keeps genuine unisons synchronized but rejects a split or new hidden same-key conflict on another channel owner',()=>{
    const p=fixture();add(p,0,0);
    p.tracks[1].locked=true;p.tracks[1].midiChannel=0;
    p.patterns[1].notes=[newNote(0,67)];
    expect(()=>run(p)).toThrow(/叠音/);
    p.patterns[1].notes=[newNote(360,67)];
    expect(()=>run(p)).toThrow(/同通道同音/);
    p.tracks[1].midiChannel=1;
    expect(run(p).strokes).toBe(1);
  });
  it('preserves clean SMF seams, rejects reversed note-off order and cross-channel raw messages that actually share an output',()=>{
    const p=fixture(),pt=p.patterns[0];
    pt.notes.push(newNote(480,67));
    expect(run(p).strokes).toBe(1);
    pt.notes[2].midiSource={onOrder:1,offOrder:12,releaseVelocity:24};
    pt.notes[3].midiSource={onOrder:11,offOrder:25,releaseVelocity:25};
    expect(()=>run(p)).toThrow(/收音/);
    pt.notes[3].midiSource.onOrder=13;
    expect(run(p).strokes).toBe(1);
    pt.midiEvents=[msg(40)];
    expect(()=>run(p)).toThrow(/MIDI 消息/);
    pt.midiEvents=[msg(0,2)];
    expect(()=>run(p)).toThrow(/MIDI 消息/);
    pt.midiEvents=[msg(0,0)];
    expect(run(p).strokes).toBe(1);
  });
  it('locates a looped controller in a cropped, unselected pattern and leaves another MIDI bus alone',()=>{
    const p=fixture();add(p,550,0);
    p.tracks[1].midiChannel=0;p.regions[1].loop=true;p.patterns[1].length=250;
    p.patterns[1].notes=[];p.patterns[1].midiEvents=[msg(33)];
    expect(()=>run(p)).toThrow(/MIDI 消息/);
    p.tracks[1].midiChannel=1;
    expect(run(p).strokes).toBe(1);
    p.patterns[1].midiEvents=[msg(33,4,{type:'sysEx',deltaTime:0,data:[1,2,3]})];
    expect(()=>run(p)).toThrow(/专属/);
  });
  it('rewrites only attack and release times in the binary wire stream, keeping Program, CC, attack/release velocities and channel',()=>{
    const p=fixture(),pt=p.patterns[0];
    p.tracks[0].sourceMidiTrack=1; p.tracks[0].midiChannel=3;
    pt.midiEvents=[msg(0,1,{type:'programChange',deltaTime:0,channel:0,programNumber:24}),msg(0,2),msg(960,10)];
    pt.notes.forEach((n,i)=>{n.midiSource={onOrder:i+3,offOrder:i+6,releaseVelocity:31+i};});
    const raw=parseMidi(exportArchivedMidi(apply(p,{spacing:12})).bytes);
    const wire=raw.tracks.map(track=>{
      let at=0;
      return track.flatMap<(number|string)[]>(e=>{
        at+=e.deltaTime;
        return e.type==='noteOn'||e.type==='noteOff'?[[at,e.type,e.noteNumber,e.velocity,e.channel]]:
          e.type==='controller'?[[at,e.type,e.controllerType,e.value,e.channel]]:
            e.type==='programChange'?[[at,e.type,e.programNumber,0,e.channel]]:[];
      });
    }).flat();
    expect(wire).toEqual([
      [0,'programChange',24,0,3],[0,'controller',11,88,3],[0,'noteOn',60,102,3],
      [80,'noteOn',64,102,3],[160,'noteOn',67,102,3],
      [240,'noteOff',60,31,3],[320,'noteOff',64,32,3],[400,'noteOff',67,33,3],[960,'controller',11,88,3],
    ]);
  });
  it('rejects corrupt previews, stale commits, oversized loops and invalid tick values without writes',()=>{
    const p=fixture(),baseline=structuredClone(p),plan=run(p);
    for (const ticks of [0,1.3,-8,961,NaN,Infinity]) expect(()=>run(p,{spacing:'ticks',ticks})).toThrow(/整数/);
    expect(()=>commitStrum(baseline,plan)).toThrow(/工程已变化/);
    expect(()=>commitStrum(p,{...plan,changes:new Map()})).toThrow(/目标已变化/);
    expect(p).toEqual(baseline);
    add(p,0,0,true);p.regions[1].loop=true;p.regions[1].length=1e9;p.patterns[1].length=1;
    expect(()=>run(p)).toThrow(/限额/);
  });
  it('holds a long pre-existing tail exactly, with zero-velocity and out-of-crop events unchanged',()=>{
    const p=fixture();
    p.regions[0].length=300;p.patterns[0].notes=chord(0,[50,65,72],1440);
    const fixed=apply(p,{holdEnd:true});
    expect(fixed.patterns[0].notes.map(n=>n.tick+n.duration)).toEqual([1440,1440,1440]);
    expect(fixed.regions).toEqual(p.regions);
  });
  it('does not silently treat a tenth NBS melody row as a kit and never edits behind a collapsed header',()=>{
    const p=fixture();for(let i=1;i<10;i++)add(p);
    p.tracks[9].instrumentId='guitar';
    const check=run(p,{},multi(p));expect(check.implicitDrums).toBe(true);expect(check.strokes).toBe(10);
    p.arrangementTrackGroups=[{id:'hidden',name:'Hidden',collapsed:true,trackIds:p.tracks.slice(8).map(t=>t.id)}];
    expect(()=>commitStrum(p,check)).toThrow(/隐藏/);
    expect(p.patterns.every(pt=>pt.notes.every(n=>n.tick===0))).toBe(true);
  });
  it('checks a simultaneous duplicate against the longest release, not just the last source note',()=>{
    const p=fixture();p.patterns[0].notes.push(newNote(0,67,128),newNote(470,67));
    expect(()=>run(p)).toThrow(/收音/);
    p.patterns[0].notes.reverse();expect(()=>run(p)).toThrow(/收音/);
  });
  it('scales to 5000 four-note chords, bounded examples and all 20000 attacks intact',()=>{
    const p=fixture(),pt=p.patterns[0];
    pt.length=p.regions[0].length=960*5000;
    pt.notes=Array.from({length:5000},(_,i)=>chord(i*960,[60,64,67,72])).flat();
    const plan=run(p);
    expect([plan.strokes,plan.changes.size,plan.examples.length,plan.collisions8]).toEqual([5000,15000,6,0]);
    const out=produce(p,d=>{commitStrum(d,plan);});
    expect(out.patterns[0].notes.map(n=>n.id)).toEqual(pt.notes.map(n=>n.id));
  });
});
