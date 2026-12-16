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

describe('note articulation split',()=>{
  it('preserves every outer boundary and sounding parameter; multi-region selection uses occurrence IDs after a single undo',()=>{
    const p=score(n(0),n(960,60),n(1920,61,480),n(2400,64));
    Object.assign(p.regions[0],{start:2400,offset:960,length:1440});
    Object.assign(p.patterns[0].notes[1],{velocity:.625,pan:-.55,detune:-21,height:3,sourceProgram:23});
    add(p,1980);
    p.tempos.push({tick:2640,bpm:150});p.timeSignatures.push({tick:2500,numerator:5,denominator:8});
    const edit=planArticulation(source(p,true),{kind:'cut',tick:2760});
    expect([edit.changes.size,edit.added,edit.skipped]).toEqual([2,2,1]);
    expect(edit.cutRows.map(r=>r.at)).toEqual([1980,2400]);
    const session=new ProjectSession(p), rev=session.revision;
    let selected=new Set<string>();
    session.transact({origin:'user',label:'split'},d=>{selected=commitArticulation(d,edit);});
    const out=session.project, read=openNbsx(saveNbsx(out));
    expect(session.revision).toBe(rev+1);
    expect(selected).toEqual(source(out,true).ids);
    expect(read.patterns).toStrictEqual(out.patterns);
    expect(read.regions).toEqual(p.regions);expect(read.tempos).toEqual(p.tempos);
    expect(out.patterns[0].notes.map(v=>[v.tick,v.duration])).toEqual([[0,960],[960,360],[1320,600],[1920,480],[2400,960]]);
    expect(out.patterns[1].notes.map(v=>[v.tick,v.duration])).toEqual([[0,780],[780,180]]);
    const parts=out.patterns[0].notes;
    expect(parts[1]).toEqual({...p.patterns[0].notes[1],duration:360});
    expect(parts[2]).toEqual({...parts[1],id:parts[2].id,tick:1320,duration:600});
    expect(parts[2].id).not.toBe(parts[1].id);
    expect([parts[0],parts[3],parts[4]]).toEqual([p.patterns[0].notes[0],p.patterns[0].notes[2],p.patterns[0].notes[3]]);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toStrictEqual(out.patterns);
  });
  it('uses independent rounded boundaries for tuplets with odd PPQ; no cumulative drift',()=>{
    for (const duration of [7,31,119,127,503,959,960,1921]) {
      for(const parts of [2,3,5,7,16,24,64].filter(count=>count<=duration)) {
        const p=score(n(240,64,duration));p.ppq=479;
        const editPlan=edit(p,divide(parts));
        const chain=[...editPlan.changes.values()][0];
        expect(chain).toHaveLength(parts);
        let next=240;
        for(const [i,v] of chain.entries()) {
          expect(v.tick).toBe(next);expect(v.duration).toBeGreaterThan(0);
          expect(Math.abs((v.tick-240)-duration*i/parts)).toBeLessThanOrEqual(.5);
          next+=v.duration;
        }
        expect(next).toBe(duration+240);
      }
    }
  });
  it('includes a short remainder, does not add seam notes at exact boundaries, respects silent and zero triggers',()=>{
    const p=score(n(120,60,960),n(120,66,400),{...n(120,65),velocity:0},n(220,62,0));
    const out=split(p,step(400));
    expect(out.patterns[0].notes.map(v=>[v.tick,v.duration])).toEqual([[120,400],[520,400],[920,160],[120,400],[120,960],[220,0]]);
    for (const tick of [0,120,1080,2040]) expect(edit(p,{kind:'cut',tick}).changes.size).toBe(0);
    expect(edit(p,{kind:'cut',tick:520}).changes.size).toBe(1);
  });
  it('places genuine note-offs before retriggers and preserves original release velocity/order in SMF',()=>{
    const p=score(n(0));
    p.patterns[0].notes[0].midiSource={onOrder:8,offOrder:27,releaseVelocity:51};
    p.patterns[0].midiEvents=[event(0,1)];
    const out=split(p,divide(3));
    expect(wire(out)).toEqual([[0,'noteOn',60,102],[320,'noteOff',60,0],[320,'noteOn',60,102],
      [640,'noteOff',60,0],[640,'noteOn',60,102],[960,'noteOff',60,51]]);
    const parts=out.patterns[0].notes;
    expect(parts[0].midiSource?.onOrder).toBe(8);expect(parts[2].midiSource?.offOrder).toBe(27);
    expect(parts[1].midiSource).toBeUndefined();
    expect(out.patterns[0].midiEvents).toEqual(p.patterns[0].midiEvents);
  });
  it('also handles a raw GM10 rhythm voice but refuses an expanding preset',()=>{
    const p=score(n(0,38));p.tracks[0].midiChannel=9;
    expect(wire(split(structuredClone(p),step(240))).filter(e=>e[1]==='noteOn').map(e=>e[0])).toEqual([0,240,480,720]);
    p.tracks[0].drumPresetId='kit';expect(()=>edit(p)).toThrow(/映射鼓组/);
  });
  it('checks controls before the first cut, imported order at the attack, and locked channels outside the selection',()=>{
    const p=score(n(0));
    p.patterns[0].notes[0].midiSource={onOrder:5,offOrder:48,releaseVelocity:0};
    for (const [tick,order] of [[0,6],[1,6],[240,8],[480,12],[800,22],[960,50]]) {
      p.patterns[0].midiEvents=[event(tick,order)];
      expect(()=>edit(p)).toThrow(/控制/);
    }
    p.patterns[0].midiEvents=[event(0,3)];expect(edit(p).added).toBe(1);
    add(p);p.tracks[1].locked=true;p.tracks[1].midiChannel=0;
    p.patterns[1].midiEvents=[event(0,1)];
    expect(()=>edit(p)).toThrow(/控制/);
    p.patterns[1].midiEvents=[];p.patterns[1].notes[0].midi=60;
    expect(()=>edit(p)).toThrow(/同音重叠/);
  });
  it('guards unselected nested and repeated notes in the same output, imported releases and archive data',()=>{
    const p=score(n(480),n(240,60,2880));
    expect(()=>planArticulation(source(p,false,true),divide())).toThrow(/同音重叠/);
    p.patterns[0].notes.pop();
    p.midi={schema:1,format:1,sourceAssetId:'original',conductor:[]};
    p.tracks[0].sourceMidiTrack=1;
    p.patterns[0].notes[0].midiSource={onOrder:1,offOrder:2,releaseVelocity:0,offSourceTrack:3};
    expect(()=>edit(p)).toThrow(/跨轨收音/);
    p.patterns[0].notes[0].midiSource.offSourceTrack=1;
    expect(()=>split(p)).toThrow(/MIDI 原始文件引用无效/);
  });
  it('reports the next unmodified attack in the same 8/12-grid cell and requires explicit confirmation',()=>{
    const p=score(n(0,60,240),n(240,60,360));
    const plan=planArticulation(source(p,false,true),step(122));
    expect(plan.warnings).toEqual([]);
    const moved=score(n(0,60,201),n(201,60,360));
    const before=structuredClone(moved);
    const crowded=planArticulation(source(moved,false,true),step(190));
    expect(crowded.warnings[0]).toMatch(/8 格.拍 1 处，12 格.拍 1 处/);
    expect(()=>commitArticulation(moved,crowded)).toThrow(/核对/);
    expect(moved).toEqual(before);
    const out=produce(moved,d=>{commitArticulation(d,crowded,true);});
    expect(out.patterns[0].notes.map(v=>v.tick)).toEqual([0,190,201]);
    expect(out.patterns[0].notes.at(-1)).toEqual(moved.patterns[0].notes[1]);
  });
  it('rejects unsafe values, source growth, invalid selection and implausible expansion atomically',()=>{
    const p=score(n(0,60,48));
    for (const pieces of [1,3.2,49,64,65,Infinity,NaN]) expect(()=>edit(p,divide(pieces))).toThrow();
    for (const ticks of [-1,0,.5,1e12+1,NaN]) expect(()=>edit(p,step(ticks))).toThrow();
    for (const tick of [-1,12.1,NaN,Infinity]) expect(()=>edit(p,{kind:'cut',tick})).toThrow();
    const long=score(n(0,60,2048));expect(()=>edit(long,step(1))).toThrow(/1024/);
    const edge=score(n(3600,60,480));expect(()=>edit(edge)).toThrow(/尾音/);
    const root=score(),plan=edit(root);
    expect(()=>commitArticulation(root,plan,true,250000)).toThrow(/25 万/);
    expect(()=>commitArticulation(root,{...plan,changes:new Map()})).toThrow(/变化/);
    expect(()=>commitArticulation(structuredClone(root),plan)).toThrow(/变化/);
    root.tracks[0].locked=true;expect(()=>commitArticulation(root,plan)).toThrow(/锁定/);
    root.tracks[0].locked=false;root.regions[0].loop=true;
    expect(()=>commitArticulation(root,plan)).toThrow(/循环/);
    root.regions[0].loop=false;root.regions.push({...root.regions[0],id:'alias',start:4800});
    expect(()=>commitArticulation(root,plan)).toThrow(/共享/);
    expect(root.patterns[0].notes).toHaveLength(1);
  });
});
