import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject, newNote, newTrack, renderNoteEvents, validateProject } from '../src/core/project';
import { exportMidi, importMidi } from '../src/core/midi';
import { openNbsx, saveNbsx } from '../src/core/container';
import { commitRegionSourceEdit, planRegionSourceEdit } from '../src/core/region-source-edit';
import { commitRegionRepeat, MAX_REPEAT_COPIES, planRegionRepeat, type RepeatOptions } from '../src/core/region-repeat';
import type { Project } from '../src/core/types';
import { expressionFixture } from './fixtures/midi';

function example() {
  const p=createProject();
  p.tempos.push({tick:4320,bpm:150});
  p.timeSignatures.push({tick:3840,numerator:5,denominator:8});
  p.markers=[{id:'bridge',tick:3840,name:'Bridge'}];
  p.cycle={start:0,end:3840,enabled:false};
  p.tracks=Array.from({length:5},(_,i)=>({...newTrack('Row '+i,i),id:'t'+i,locked:i===2}));
  p.arrangementTrackGroups=[{id:'hidden',name:'Extra',trackIds:['t3','t4'],collapsed:true}];
  p.patterns=[
    {id:'a',name:'Phrase',length:960,notes:[newNote(0,60,160),newNote(360,62,200),newNote(840,64,360)]},
    {id:'b',name:'Response',length:1920,notes:[newNote(0,72),newNote(720,70),newNote(1440,71)]},
    {id:'c',name:'Untouched',length:960,notes:[newNote(480,74)]},
  ];
  p.regions=[
    {id:'r0',patternId:'a',trackId:'t0',start:480,offset:360,length:1680,loop:true,name:'Verse',color:'#CC3344',
      chords:[{name:'C',start:0,end:960},{name:'G',start:960,end:1920}]},
    {id:'r1',patternId:'b',trackId:'t1',start:960,offset:0,length:1920,loop:false},
    {id:'r2',patternId:'c',trackId:'t2',start:240,offset:0,length:960,loop:false},
    {id:'r3',patternId:'c',trackId:'t3',start:2400,offset:0,length:960,loop:false},
  ];
  return validateProject(p);
}
const defaults:RepeatOptions={copies:2,mode:'independent',range:'selection'};
function repeat(p:Project, options:Partial<RepeatOptions>={}, ids=['r0','r1']) {
  const plan=planRegionRepeat(p,new Set(ids),{...defaults,...options});
  return produce(p,d=>{commitRegionRepeat(d,plan);});
}
function starts(p:Project,id:string) {
  return renderNoteEvents(p,true).notes.filter(n=>n.trackId===id)
    .map(n=>[n.absoluteTick,n.midi,n.velocity,n.duration,n.height,n.effectivePan,n.detune]);
}
function flatLane() {
  const p=createProject();
  p.regions[0].id='r0';p.tracks[0].id='t0';p.regions[0].trackId='t0';
  p.regions[0].length=p.patterns[0].length=960;
  p.patterns[0].notes=[newNote(0,60,960)];
  return p;
}
describe('repeat selected blocks without ripple',()=>{
  it('makes each copy independent with the original clip offsets, internal loops, hidden notes, gaps and release times',()=>{
    const p=example(), before=structuredClone(p);
    const plan=planRegionRepeat(p,new Set(['r0','r1']),defaults);
    expect(plan).toMatchObject({count:4,triggers:18,rows:2,first:2880,last:7680,step:2400,loops:1});
    const out=repeat(p);
    expect(p).toEqual(before);
    expect(out.patterns).toHaveLength(7);
    expect(out.regions.slice(0,4)).toEqual(p.regions);
    expect(out.regions.slice(4).map(r=>r.start)).toEqual([2880,3360,5280,5760]);
    for (const [i,r] of out.regions.slice(4).entries()) {
      const old=p.regions[i%2], source=p.patterns[i%2], clone=out.patterns[i+3];
      expect(r).toEqual({...old,start:r.start,id:r.id,patternId:clone.id});
      if (old.chords) expect(r.chords).not.toBe(old.chords);
      expect(source.id).not.toBe(clone.id);
      expect(source.notes.map(n=>n.id)).not.toEqual(clone.notes.map(n=>n.id));
      expect(clone.notes.map(({id,...n})=>n)).toEqual(source.notes.map(({id,...n})=>n));
    }
    for (const id of ['t0','t1']) {
      const old=starts(p,id);
      expect(starts(out,id)).toEqual([0,2400,4800].flatMap(d=>old.map(([t,...n])=>[t+d,...n])));
    }
    for (const id of ['t2','t3'])expect(starts(out,id)).toEqual(starts(p,id));
    expect(out.tempos).toBe(p.tempos);expect(out.timeSignatures).toBe(p.timeSignatures);
    expect(out.markers).toBe(p.markers);expect(out.cycle).toBe(p.cycle);
    const back=openNbsx(saveNbsx(out));
    expect(back.regions).toEqual(out.regions);
    expect(back.patterns).toEqual(out.patterns);
  });
  it('keeps cycle head/tail silence through a meter and tempo change and unlinks only the last shared occurrence',()=>{
    const p=example(), out=repeat(p,{range:'cycle',mode:'linked'});
    expect(out.patterns).toBe(p.patterns);
    expect(out.regions.slice(4).map(r=>[r.start,r.patternId])).toEqual([[4320,'a'],[4800,'b'],[8160,'a'],[8640,'b']]);
    const plan=planRegionSourceEdit(out,new Set([out.regions[6].id]),'unlink');
    const once=produce(out,d=>{commitRegionSourceEdit(d,plan);});
    expect(once.patterns).toHaveLength(4);
    expect(once.regions[6].patternId).not.toBe('a');
    expect(once.regions.filter((_,i)=>i!==6)).toEqual(out.regions.filter((_,i)=>i!==6));
    expect(exportMidi(once).bytes).toEqual(exportMidi(out).bytes);
    const changed=produce(once,d=>{d.patterns.at(-1)!.notes[1].midi++;});
    expect(starts(changed,'t0').filter(([_,midi])=>midi===63).map(([t])=>t)).toEqual([8160,9120]);
    expect(out.cycle).toEqual(p.cycle);
  });
  it('rejects existing destinations including the last copy, and intersections between new regions',()=>{
    const p=example();
    p.regions.push({...p.regions[1],id:'late',start:7300,length:120});
    const before=structuredClone(p);
    expect(()=>repeat(p)).toThrow(/已有片段/);
    expect(p).toEqual(before);
    expect(repeat(structuredClone(p),{copies:1}).regions).toHaveLength(7);
    p.regions.at(-1)!.start=1920;
    expect(()=>repeat(p,{},['r0','r1','late'])).toThrow(/新副本互相重叠/);
    expect(repeat(p,{},['r0']).regions).toHaveLength(7); // other tracks need not be empty
  });
  it('rejects a same-pitch spill and a same-tick overlap with a reversed release, while permitting a clean seam',()=>{
    const p=flatLane();
    const clear=repeat(structuredClone(p),{copies:1},['r0']);
    const events=parseMidi(exportMidi(clear).bytes).tracks[1].filter(e=>e.type==='noteOn'||e.type==='noteOff');
    expect(events.map(e=>[e.type,e.deltaTime])).toEqual([['noteOn',0],['noteOff',960],['noteOn',0],['noteOff',960]]);
    p.patterns[0].notes[0].duration=961;
    expect(()=>repeat(p,{copies:1},['r0'])).toThrow(/尾音重叠/);
    p.patterns[0].notes[0].duration=960;
    p.patterns.push({id:'trim',name:'Trim',length:2880,notes:[newNote(1920,60,120)]});
    p.regions.push({id:'later',trackId:'t0',patternId:'trim',start:1920,offset:1920,length:960,loop:false});
    expect(()=>repeat(p,{copies:1},['r0'])).toThrow(/收音顺序/);
    p.patterns[1].notes[0].midi=61;
    expect(repeat(p,{copies:1},['r0']).regions).toHaveLength(3);
  });
  it('tests hidden tracks on the same MIDI channel, including tails of previously overlapping notes',()=>{
    const p=example();
    p.tracks[3].midiChannel=0;
    p.patterns[2].notes=[newNote(450,62,120),newNote(455,62,3)];
    expect(()=>repeat(p)).toThrow(/尾音重叠/);
    p.tracks[3].midiChannel=4;
    expect(repeat(p).regions).toHaveLength(8);
  });
  it('uses rendered drum pitch, duration and offsets, not just MIDI trigger pitch, to validate a spill',()=>{
    const p=flatLane();
    p.tracks[0].drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'m',trigger:60,notes:[
      {id:'hit',instrumentId:'snare',midi:65,offsetBeats:.25,durationBeats:1.5,velocity:.7},
    ]}]}];
    expect(()=>repeat(p,{},['r0'])).toThrow(/尾音重叠/);
    p.drumPresets[0].mappings[0].notes[0].durationBeats=.5;
    const out=repeat(p,{},['r0']);
    expect(starts(out,'t0').map(([t,m])=>[t,m])).toEqual([[240,65],[1200,65],[2160,65]]);
    expect(out.drumPresets).toBe(p.drumPresets);
  });
  it('rejects protected selections, but allows independent copies of an otherwise protected shared source',()=>{
    const p=example();
    p.regions[2].patternId='a';p.regions[3].patternId='a';
    const before=structuredClone(p);
    for(const r of ['r2','r3']) expect(()=>repeat(p,{},['r0',r])).toThrow(/锁定|隐藏|折叠/);
    expect(()=>repeat(p,{mode:'linked'})).toThrow(/原音符源/);
    expect(()=>planRegionRepeat(p,new Set(['r0']),defaults,'guitar')).toThrow(/筛选|隐藏/);
    const out=repeat(structuredClone(p));
    expect(out.regions.slice(0,4)).toEqual(p.regions);
    expect(p).toEqual(before);
    p.tracks[2].locked=false;
    p.arrangementTrackGroups![0].collapsed=false;
    expect(planRegionRepeat(p,new Set(['r0']),{...defaults,mode:'linked'}).linkedOwners).toBe(2);
  });
  it('validates empty locators, full containment, count range, total object budget and stale selections',()=>{
    const p=example(), ids=new Set(['r0','r1']);
    for(const copies of [0,-1,.5,Infinity,NaN,MAX_REPEAT_COPIES+1])
      expect(()=>repeat(p,{copies})).toThrow(/份数/);
    expect(repeat(structuredClone(p),{copies:MAX_REPEAT_COPIES}).regions).toHaveLength(4+MAX_REPEAT_COPIES*2);
    expect(()=>repeat(p,{},[])).toThrow(/选择/);
    expect(()=>repeat(p,{},['missing','r0'])).toThrow(/选区已变化/);
    expect(()=>repeat(p,{mode:'bad' as any})).toThrow(/重复方式/);
    expect(()=>repeat(p,{copies:128},Array.from({length:65},(_,i)=>'r'+i))).toThrow(/8192/);
    const plan=planRegionRepeat(p,ids,defaults);
    expect(()=>produce(p,d=>{d.regions[0].start++;commitRegionRepeat(d,plan);})).toThrow(/已变化/);
    delete p.cycle;expect(()=>repeat(p,{range:'cycle'})).toThrow(/有效的循环/);
    p.cycle={start:200,end:200,enabled:true};
    expect(()=>repeat(p,{range:'cycle'})).toThrow(/有效的循环/);
    p.cycle={start:600,end:3840,enabled:true};expect(()=>repeat(p,{range:'cycle'})).toThrow(/完整包住/);
    p.cycle={start:0,end:2700,enabled:false};expect(()=>repeat(p,{range:'cycle'})).toThrow(/完整包住/);
    p.regions[0].length=1e11;
    expect(()=>repeat(p)).toThrow(/25 万/);
    p.regions[0].length=1680;p.regions[0].start=1e12-1700;
    expect(()=>repeat(p,{},['r0'])).toThrow(/时间范围/);
  });
  it('rejects archived MIDI and same-channel controller changes without writing the project',()=>{
    const p=importMidi(expressionFixture(),'archive.mid').project;
    const before=structuredClone(p);
    expect(()=>repeat(p,{},[p.regions[0].id])).toThrow(/路由或控制/);
    expect(p).toEqual(before);
    const plain=example();
    plain.tracks[3].midiChannel=0;
    plain.patterns[2].midiEvents=p.patterns[0].midiEvents;
    expect(()=>repeat(plain)).toThrow(/同通道/);
  });
});
