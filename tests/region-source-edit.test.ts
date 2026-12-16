import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { createProject,newNote,newTrack,renderNoteEvents,validateProject } from '../src/core/project';
import { createDefaultDelay } from '../src/core/delay';
import { exportMidi,importMidi,originalMidi } from '../src/core/midi';
import { openNbsx,saveNbsx } from '../src/core/container';
import { commitRegionSourceEdit, planRegionSourceEdit, type RegionSourceMode } from '../src/core/region-source-edit';
import type { Project } from '../src/core/types';
import { expressionFixture } from './fixtures/midi';

function lesson() {
  const p=createProject();
  p.tempos.push({tick:1680,bpm:150});
  p.timeSignatures.push({tick:2040,numerator:5,denominator:8});
  p.cycle={start:100,end:5700,enabled:true};
  p.tracks=Array.from({length:5},(_,i)=>({...newTrack('row'+i,i),id:'t'+i,locked:i===3}));
  p.arrangementTrackGroups=[{id:'f',name:'Folder',trackIds:['t2','t4'],collapsed:true}];
  p.patterns=[{id:'src',name:'Phrase',length:960,notes:[
    {...newNote(0,60,720),id:'a'}, {...newNote(360,65,800),id:'b'}, {...newNote(840,68,480),id:'c'},
  ]},{id:'other',name:'Other',length:720,notes:[newNote(240,50,119)]}];
  p.regions=p.tracks.slice(0,4).map((t,i)=>({
    id:'r'+i,trackId:t.id,patternId:'src',start:i*240,offset:i===0?360:0,length:i===0?2520:960,loop:i===0,
  }));
  p.regions[0].chords=[{name:'C',start:360,end:1500},{name:'G',start:1500,end:2880}];
  p.regions.push({id:'other-clip',trackId:'t0',patternId:'other',start:120,offset:0,length:600,loop:false});
  return validateProject(p);
}
function apply(p:Project,mode:RegionSourceMode,...names:string[]) {
  const plan=planRegionSourceEdit(p,new Set(names),mode);
  return produce(p,d=>{commitRegionSourceEdit(d,plan);});
}
function timeline(p:Project) {
  return renderNoteEvents(p,true).notes.map(n=>[n.regionId,n.absoluteTick,n.duration,n.midi,n.velocity,n.effectivePan,
    n.detune,n.height,n.effectiveInstrument,n.gain]);
}
function patternOf(p:Project,regionId:string) {
  const id=p.regions.find(r=>r.id===regionId)!.patternId;
  return p.patterns.find(t=>t.id===id)!;
}

describe('independent in-place region source edits',()=>{
  it('unlinks just the active owner and preserves its loop, local crop, hidden and locked aliases',()=>{
    const p=lesson(),before=structuredClone(p),out=apply(p,'unlink','r0');
    expect(p).toEqual(before);
    expect(out.patterns).toHaveLength(p.patterns.length+1);
    expect(out.patterns[0]).toBe(p.patterns[0]);
    expect(out.regions.slice(1)).toEqual(p.regions.slice(1));
    expect(out.regions[0]).toEqual({...p.regions[0],patternId:out.patterns.at(-1)!.id});
    const clone=patternOf(out,'r0');
    expect(clone.notes[0].tick).toBe(0); // retained behind the trim
    expect(clone.notes.map(n=>n.id)).not.toEqual(['a','b','c']);
    expect(timeline(out)).toEqual(timeline(p));
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
    expect(()=>apply(out,'unlink','r0')).toThrow(/独立/);
  });
  it('when all aliases are selected, keep one identity; never orphan the original source or move clips',()=>{
    const p=lesson();p.tracks[3].locked=false;p.arrangementTrackGroups![0].collapsed=false;
    const out=apply(p,'unlink','r3','r1','r2','r0','other-clip');
    expect(out.patterns.length).toBe(5);
    expect(new Set(out.regions.map(r=>r.patternId)).size).toBe(5);
    expect(out.regions.map(r=>r.id)).toEqual(p.regions.map(r=>r.id));
    expect(out.regions[0]).toBe(p.regions[0]);
    expect(out.regions[4]).toBe(p.regions[4]);
    expect(timeline(out)).toEqual(timeline(p));
  });
  it('expands cropped repetitions in place and preserves overlapping clips, trailing notes, chords, tempo and cycle locators',()=>{
    const p=lesson(), plan=planRegionSourceEdit(p,new Set(['r0','r1']),'expand');
    expect(plan).toMatchObject({added:6,starts:8,tails:2,hidden:1,untouched:1,newPatterns:1,unchangedAliases:3});
    const out=apply(p,'expand','r0','r1');
    expect(out.regions[0]).toEqual({...p.regions[0],patternId:out.patterns.at(-1)!.id,loop:false});
    expect(out.regions.slice(1)).toEqual(p.regions.slice(1));
    expect(patternOf(out,'r1')).toBe(p.patterns[0]);
    const added=patternOf(out,'r0');
    expect(added.length).toBe(2880);
    expect(added.notes.map(n=>n.tick)).toEqual([0,360,840,960,1320,1800,1920,2280,2760]);
    expect(added.notes.at(-1)!.duration).toBe(480);
    expect(timeline(out)).toEqual(timeline(p));
    expect(out.cycle).toEqual(p.cycle);
    expect(out.tempos).toEqual(p.tempos);
    expect(out.timeSignatures).toEqual(p.timeSignatures);
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
    const back=openNbsx(saveNbsx(out));
    expect(back.patterns).toEqual(out.patterns);
    expect(back.regions).toEqual(out.regions);
    expect(timeline(back)).toEqual(timeline(p));
    expect(()=>apply(back,'expand','r0')).toThrow(/均未启用/);
    const edited=produce(back,d=>{d.patterns.at(-1)!.notes.at(-1)!.midi++;});
    expect(timeline(edited).filter((row,i)=>row[3]!==timeline(back)[i][3])).toHaveLength(1);
    expect(patternOf(edited,'r1')).toEqual(p.patterns[0]);
  });
  it('retains the old source for any unselected aliases, even when two overlapping loops are expanded together',()=>{
    const p=lesson();p.regions[1].loop=true;p.regions[1].length=3500;
    p.regions[1].trackId='t0'; p.regions[1].start=123;
    const out=apply(p,'expand','r1','r0');
    expect(out.patterns.length).toBe(4);
    expect(patternOf(out,'r2')).toBe(p.patterns[0]);
    expect(new Set(out.regions.slice(0,3).map(r=>r.patternId)).size).toBe(3);
    expect(timeline(out)).toEqual(timeline(p));
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
  });
  it('handles different crop windows after many periods without visiting the missing cycles',()=>{
    const p=lesson(); const r=p.regions[0];r.offset=960*10000000+360;r.length=600;
    const out=apply(p,'expand','r0');
    expect(patternOf(out,'r0').notes).toHaveLength(5);
    expect(timeline(out)).toEqual(timeline(p));
    expect(out.regions[0].offset).toBe(r.offset);
    expect(out.regions[0].chords).toEqual(r.chords);
  });
  it('unlinks archived MIDI without duplicating output messages, rejects inexact control-stream expansion',()=>{
    const bytes=expressionFixture(), p=importMidi(bytes,'fixture.mid').project;
    p.regions.push({...p.regions[0],id:'repeat',start:4000,loop:true});
    const out=apply(p,'unlink','repeat');
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
    expect(originalMidi(out)!.bytes).toEqual(bytes);
    const events=patternOf(out,'repeat').midiEvents!;
    expect(events.map(e=>e.id)).not.toEqual(p.patterns[0].midiEvents!.map(e=>e.id));
    expect(events.map(({id,...e})=>e)).toEqual(p.patterns[0].midiEvents!.map(({id,...e})=>e));
    expect(()=>apply(out,'expand','repeat')).toThrow(/路由或控制/);
  });
  it('preserves drum trigger mappings, delay tails and muted output',()=>{
    const p=lesson();
    p.tracks[0].muted=true;p.tracks[0].drumPresetId='kit';
    p.tracks[0].delay={...createDefaultDelay(),enabled:true};
    p.drumPresets=[{id:'kit',name:'mapped',mappings:[60,65,68,50].map(trigger=>({
      id:'m'+trigger,trigger,notes:[{id:'h'+trigger,instrumentId:'snare',midi:66,offsetBeats:.125,durationBeats:.25,velocity:.65}],
    }))}];
    const out=apply(p,'expand','r0');
    expect(out.drumPresets).toBe(p.drumPresets);
    expect(out.tracks).toEqual(p.tracks);
    expect(timeline(out)).toEqual(timeline(p));
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
  });
  it('rejects stale, protected, hidden, filtered, out-of-domain and excessive results atomically',()=>{
    const p=lesson(), before=structuredClone(p), ids=new Set(['r0']);
    for (const id of ['r2','r3','missing'])
      expect(()=>apply(p,'expand','r0',id)).toThrow(/锁定|选区已变化/);
    expect(()=>planRegionSourceEdit(p,ids,'unlink','guitar')).toThrow(/隐藏/);
    const plan=planRegionSourceEdit(p,ids,'expand');
    expect(()=>produce(p,d=>{d.regions[0].length++;commitRegionSourceEdit(d,plan);})).toThrow(/已变化/);
    expect(p).toEqual(before);
    p.regions[0].length=1e12;
    expect(()=>planRegionSourceEdit(p,ids,'expand')).toThrow(/上限/);
    p.regions[0].length=1e10;
    expect(()=>planRegionSourceEdit(p,ids,'expand')).toThrow(/25 万/);
  });
  it('bounds the verification work even with a large matrix of silent aliases',()=>{
    const p=createProject();
    p.tracks=Array.from({length:4000},(_,i)=>({...p.tracks[0],id:'t'+i}));
    p.regions=p.tracks.map((t,i)=>({...p.regions[0],id:'r'+i,trackId:t.id,loop:true}));
    expect(()=>apply(p,'expand',...p.regions.map(r=>r.id))).toThrow(/轨道与片段组合太多/);
    expect(p.patterns).toHaveLength(1);
  });
  it('does not silently change the order of simultaneous retriggers on an overlapping region',()=>{
    const p=lesson();
    p.regions[4].start=120;p.patterns[1].notes[0]={...newNote(480,60,120),velocity:.2};
    expect(()=>apply(p,'expand','r0')).toThrow(/同刻 MIDI/);
    expect(p.patterns).toHaveLength(2);
  });
});
