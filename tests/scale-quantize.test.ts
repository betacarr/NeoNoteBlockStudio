import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx,saveNbsx } from '../src/core/container';
import { importMidi } from '../src/core/midi-import';
import { exportArchivedMidi } from '../src/core/midi-export';
import { openShapeSource } from '../src/core/note-shape';
import { projectMultiRoll } from '../src/core/multi-roll';
import { planScaleQuantize,commitScaleQuantize,scaleOffsets,SCALES,type ScaleCommand } from '../src/core/scale-quantize';
import type { Project,StoredMidiEvent } from '../src/core/types';

const major:ScaleCommand={root:0,scale:'major',tie:'up'};
const fixture=(...pitches:number[])=>{
  const p=createProject();
  p.patterns[0].notes=pitches.map((m,i)=>newNote(i*480,m,240));
  return p;
};
function add(p:Project, pitch:number, start=0) {
  const id='b'+p.regions.length;
  p.tracks.push(newTrack('Extra',p.tracks.length));
  p.patterns.push({id,notes:[newNote(0,pitch,120)],length:1920,name:id});
  p.regions.push({id:id+'r',patternId:id,trackId:p.tracks.at(-1)!.id,start,offset:0,length:1920,loop:false});
}
const editable=(p:Project)=>new Set(p.tracks.map(t=>t.id));
const source=(p:Project, ids=new Set(p.patterns[0].notes.map(n=>n.id)))=>
  openShapeSource(p,p.regions[0].id,ids,editable(p));
const roll=(p:Project)=>{
  const id=p.regions[0].id, visible=editable(p);
  const view=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),id,visible)!;
  return openShapeSource(p,id,new Set(view.byId.keys()),visible,view);
};
const plan=(p:Project,cmd:Partial<ScaleCommand>={},s=source(p))=>planScaleQuantize(s,{...major,...cmd});
const move=(p:Project,cmd:Partial<ScaleCommand>={},accept=false)=>produce(p,d=>{commitScaleQuantize(d,plan(p,cmd),accept);});
const msg=(event:StoredMidiEvent['event'],tick=0,order=2)=>({id:'event-'+order,order,tick,event});

describe('scale quantize',()=>{
  it('nearest pitch with explicit ties in all 12 keys, preserving the existing scale degrees',()=>{
    expect(scaleOffsets(major)).toEqual([0,1,0,1,0,0,1,0,1,0,1,0]);
    expect(scaleOffsets({...major,tie:'down'})).toEqual([0,-1,0,-1,0,0,-1,0,-1,0,-1,0]);
    for (const scale of Object.keys(SCALES) as ScaleCommand['scale'][]) {
      for (let root=0;root<12;root++) for(const tie of ['up','down'] as const) {
        const shifts=scaleOffsets({root,scale,tie});
        const members=[-12,0,12].flatMap(octave=>SCALES[scale].steps.map(i=>root+octave+i));
        const expected=shifts.map((_,pc)=>members.map(m=>m-pc).sort((a,b)=>Math.abs(a)-Math.abs(b)||(tie==='up'?b-a:a-b))[0]);
        expect(shifts).toEqual(expected);
      }
    }
  });
  it('rejects invalid keys, scale and direction and does not clamp MIDI or NBS boundaries',()=>{
    for(const bad of [-1,12,NaN,5.8])expect(()=>scaleOffsets({...major,root:bad})).toThrow(/主音/);
    expect(()=>scaleOffsets({...major,scale:'constructor' as never})).toThrow(/音阶/);
    expect(()=>scaleOffsets({...major,tie:'closest' as never})).toThrow(/等距/);
    expect(()=>plan(fixture(127),{root:9})).toThrow(/MIDI 0/);
    expect(()=>plan(fixture(0),{root:2,tie:'down'})).toThrow(/MIDI 0/);
    expect(()=>plan(fixture(108),{root:2})).toThrow(/NBS/);
    expect(()=>plan(fixture(21),{root:6,tie:'down'})).toThrow(/NBS/);
    expect(move(fixture(108),{root:2,tie:'down'},true).patterns[0].notes[0].midi).toBe(107);
  });
  it('updates only the chosen raw notes of two cropped clips in a single undo, redo and round trip',()=>{
    const p=fixture(66,61,63,65);add(p,70,480);
    Object.assign(p.regions[0],{length:960,offset:480,start:1920});
    p.patterns[1].notes.push(newNote(480,60,120));
    const before=structuredClone(p),s=roll(p),r=plan(p,{},s);
    expect(r.changes.size).toBe(3);
    expect([...r.changes.keys()].some(id=>id.startsWith('roll:'))).toBe(false);
    expect(r.pitchRows).toEqual([{midi:61,target:62,count:1},{midi:63,target:64,count:1},{midi:70,target:71,count:1}]);
    expect(p).toEqual(before);
    const want=structuredClone(p);
    want.patterns[0].notes[1].midi=62;want.patterns[0].notes[2].midi=64;want.patterns[1].notes[0].midi=71;
    const session=new ProjectSession(p),at=session.revision;
    session.transact({origin:'user',label:'pitch'},d=>{commitScaleQuantize(d,r);});
    expect(session.revision).toBe(at+1);
    const saved=openNbsx(saveNbsx(session.project));
    expect(saved.patterns).toStrictEqual(want.patterns);
    expect(saved.regions).toEqual(want.regions);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toStrictEqual(want.patterns);
  });
  it('rejects a new collision from two different moving keys; preserves already-layered unisons',()=>{
    const p=fixture(68,70);p.patterns[0].notes[1].tick=0;
    expect(()=>plan(p,{scale:'pentatonic'})).toThrow(/重叠/);
    p.patterns[0].notes[1].midi=68;
    expect(move(p,{scale:'pentatonic'}).patterns[0].notes.map(n=>n.midi)).toEqual([69,69]);
  });
  it('includes unselected and hidden notes, loop occurrences, other tracks and equal-time release ordering',()=>{
    const p=fixture(61,62),a=p.patterns[0].notes;
    a[1].tick=210;
    expect(()=>plan(p,{},source(p,new Set([a[0].id])))).toThrow(/重叠/);
    a[1].tick=240;expect(plan(p).changes.size).toBe(1);
    a[0].midiSource={onOrder:1,offOrder:4,releaseVelocity:0};
    a[1].midiSource={onOrder:3,offOrder:6,releaseVelocity:0};
    expect(()=>plan(p)).toThrow(/收音/);
    const b=fixture(61);b.patterns[0].notes[0].tick=3840;add(b,62);
    b.patterns[0].length=b.regions[0].length=7680;b.regions[1].loop=true;b.regions[1].length=5760;
    b.tracks[1].midiChannel=0;b.tracks[1].locked=true;
    expect(()=>plan(b)).toThrow(/重叠/);
    b.tracks[1].midiChannel=1;expect(plan(b).changes.size).toBe(1);
  });
  it('accepts an imported same-stream off-before-on; rejects separate release routing',()=>{
    const raw=fixture(61,62);
    raw.patterns[0].notes[0].duration=480;
    const p=importMidi(exportArchivedMidi(raw).bytes,'seam.mid').project;
    const a=p.patterns[0].notes[0];
    expect(a.midiSource!.offSourceTrack).toBe(p.tracks[0].sourceMidiTrack);
    const out=move(p);
    const events=parseMidi(exportArchivedMidi(out).bytes).tracks.flat()
      .filter(e=>e.type==='noteOn'||e.type==='noteOff')
      .map(e=>[e.type,e.noteNumber,e.deltaTime]);
    expect(events).toEqual([['noteOn',62,0],['noteOff',62,480],['noteOn',62,0],['noteOff',62,240]]);
    const split=structuredClone(p);
    split.patterns[0].notes[0].midiSource!.offSourceTrack=0;
    expect(()=>plan(split)).toThrow(/收音.*通道 1，MIDI 62，tick 480/);
  });
  it('accepts default MIDI routing and blocks a non-default port without touching notes',()=>{
    const p=fixture(61);
    p.patterns[0].midiEvents=[msg({type:'portPrefix',meta:true,deltaTime:0,port:0})];
    expect(plan(p).changes.size).toBe(1);
    p.patterns[0].midiEvents=[msg({type:'portPrefix',meta:true,deltaTime:0,port:3})];
    expect(()=>plan(p)).toThrow(/端口/);
    expect(p.patterns[0].notes[0].midi).toBe(61);
  });
  it('preserves release velocity, CC, bend, key signature and detune; warns rather than rewriting them',()=>{
    const p=fixture(61),pt=p.patterns[0];
    Object.assign(pt.notes[0],{detune:12,pan:.25,midiSource:{onOrder:3,offOrder:7,releaseVelocity:51}});
    pt.midiEvents=[msg({type:'controller',channel:0,deltaTime:0,controllerType:11,value:75}),
      msg({type:'pitchBend',channel:0,deltaTime:0,value:72},120,4),
      msg({type:'keySignature',deltaTime:0,meta:true,key:1,scale:0},0,1)];
    const r=plan(p);
    expect(r.warnings.join('')).toMatch(/微调.*弯音.*调号/);
    expect(()=>move(p)).toThrow(/核对/);
    const out=move(p,{},true);
    expect(out.patterns[0].notes[0]).toEqual({...pt.notes[0],midi:62});
    const before=parseMidi(exportArchivedMidi(p).bytes), after=parseMidi(exportArchivedMidi(out).bytes);
    for (const t of before.tracks) for(const e of t) if(e.type==='noteOn'||e.type==='noteOff')e.noteNumber=62;
    expect(after).toEqual(before);
  });
  it('refuses key-bound messages on a different source sharing the bus, or unknown SysEx',()=>{
    const p=fixture(61);add(p,67);p.tracks[1].midiChannel=0;
    for (const event of [
      msg({type:'noteAftertouch',channel:1,deltaTime:0,noteNumber:61,amount:99}),
      msg({type:'noteOff',channel:1,deltaTime:0,noteNumber:61,velocity:47}),
      msg({type:'sysEx',deltaTime:0,data:[0x7e,0x7f,9,1,0xf7]}),
    ]) {
      p.patterns[1].midiEvents=[event];
      expect(()=>plan(p)).toThrow(/触后|专属/);
    }
  });
  it('keeps all percussion, zero velocity and already in-key notes; distinguishes implicit channel 10',()=>{
    const p=fixture(61,63,65,66);
    p.patterns[0].notes[0].velocity=0;p.patterns[0].notes[1].instrumentId='hat';
    add(p,70);p.tracks[1].midiChannel=9;
    const r=plan(p,{},roll(p));
    expect([r.changes.size,r.drums,r.unchanged,r.source.silent]).toEqual([1,2,1,1]);
    p.tracks[0].drumPresetId='kit';expect(plan(p).changes.size).toBe(0);
    const other=fixture(60);
    for(let i=1;i<10;i++)add(other,i===9?61:65);
    const q=plan(other,{},roll(other));
    expect(q.warnings.join('')).toContain('通道 10');
    expect(q.changes.size).toBe(1);
  });
  it('requires explicit acceptance for out-of-instrument range and always leaves no-op projects untouched',()=>{
    const p=fixture(53); // F3 is in C major, but not in G major
    const r=plan(p,{root:7,tie:'down'});
    expect(r.warnings.join('')).toMatch(/音域/);
    expect(()=>move(p,{root:7,tie:'down'})).toThrow(/核对/);
    expect(move(p)).toBe(p);
  });
  it('rejects stale choices, hidden, locked, linked and looping sources without any partial write',()=>{
    const p=fixture(61,63), original=structuredClone(p), r=plan(p);
    expect(()=>commitScaleQuantize(structuredClone(p),r)).toThrow(/变化/);
    (r.changes as Map<string,number>).set(p.patterns[0].notes[0].id,55);
    expect(()=>commitScaleQuantize(p,r)).toThrow(/目标/);expect(p).toEqual(original);
    expect(()=>openShapeSource(p,p.regions[0].id,new Set([p.patterns[0].notes[0].id]),new Set())).toThrow(/隐藏/);
    p.tracks[0].locked=true;expect(()=>plan(p)).toThrow(/锁定/);
    p.tracks[0].locked=false;p.regions[0].loop=true;expect(()=>plan(p)).toThrow(/循环/);
    p.regions[0].loop=false;p.regions.push({...p.regions[0],id:'alias'});expect(()=>plan(p)).toThrow(/共享/);
  });
  it('scans 20k notes once per plan without folding or changing note order',()=>{
    const p=fixture(),count=20000;
    p.patterns[0].length=p.regions[0].length=count*5;
    p.patterns[0].notes=Array.from({length:count},(_,i)=>newNote(i*5,i%2?61:65,3));
    const r=plan(p);expect(r.changes.size).toBe(10000);
    const result=move(p);
    expect(result.patterns[0].notes.every((n,i)=>n.id===p.patterns[0].notes[i].id && n.tick===i*5 && n.midi===(i%2?62:65))).toBe(true);
  });
});
