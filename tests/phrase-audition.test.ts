import { describe,expect,it } from 'vitest';
import { planPhraseAudition,type PhraseSource } from '../src/audio/phrase-audition';
import { monitorNoteEvents } from '../src/audio/backends/instrument';
import { createDefaultDelay } from '../src/core/delay';
import { projectMultiRoll } from '../src/core/multi-roll';
import { createProject,newNote,newTrack,renderNoteEvents } from '../src/core/project';
import { createTempoMap } from '../src/core/time';
import type { Project } from '../src/core/types';

function example() {
  const p=createProject();
  p.tracks[0].locked=true;p.tracks[0].pan=-.3;
  p.tracks.push(newTrack('Response',1),{...newTrack('Unrelated',2),solo:true});
  p.tempos=[{tick:0,bpm:80},{tick:1200,bpm:120},{tick:2640,bpm:60},{tick:4080,bpm:150}];
  p.patterns=[
    {id:'a',name:'A',length:3840,notes:[
      {...newNote(240,49),id:'cropped'},{...newNote(960,61),id:'a1',pan:.2},
      {...newNote(1920,64),id:'a2',muted:true},{...newNote(2160,67),id:'zero',velocity:0}]},
    {id:'b',name:'Loop',length:960,notes:[{...newNote(480,73),id:'b1'}]}
  ];
  p.regions=[
    {id:'ra',trackId:p.tracks[0].id,patternId:'a',start:1200,length:3360,offset:480,loop:false},
    {id:'rb',trackId:p.tracks[1].id,patternId:'b',start:1800,length:1920,offset:120,loop:true},
    {id:'other',trackId:p.tracks[2].id,patternId:'a',start:1440,length:3840,offset:0,loop:false}
  ];
  p.cycle={start:0,end:3840,enabled:true};
  p.reference={assetId:'background',startTick:0,gain:.7};
  return p;
}
function clips(p:Project,regions=['ra','rb']):PhraseSource {
  return {project:p,selection:{kind:'clips',regions:new Set(regions),audio:new Set()},visible:new Set(p.tracks.map(t=>t.id))};
}
function single(p:Project,id:string,primaryId='ra'):PhraseSource {
  return {...clips(p),selection:{kind:'notes',primaryId,ids:new Set([id])}};
}
describe('one-shot audition of selected MIDI only',()=>{
  it('keeps cropped onsets, aliases, loops and unrelated solo switches independent of the transport',()=>{
    const p=example(),old=structuredClone(p);
    const s=planPhraseAudition(clips(p));
    expect(s).toMatchObject({count:5,first:1680,last:3360,muted:1,zero:1,voices:3,tracks:2});
    expect(s.preview.tempos).toEqual([{tick:0,bpm:120},{tick:960,bpm:60},{tick:2400,bpm:150}]);
    expect(s.preview.reference).toBeUndefined();expect(s.preview.audioClips).toBeUndefined();
    expect(s.preview.cycle).toBeUndefined();
    const notes=monitorNoteEvents(s.preview).notes;
    expect(notes.map(n=>[n.absoluteTick,n.midi])).toEqual([[0,61],[480,73],[1440,73]]);
    expect(notes[0].effectivePan).toBeCloseTo(-.1);
    expect(new Set(notes.map(n=>n.id)).size).toBe(3);
    const actual=createTempoMap(s.preview),orig=createTempoMap(p);
    for (const n of notes)
      expect(actual.seconds(n.absoluteTick)).toBeCloseTo(orig.seconds(n.absoluteTick+s.first)-orig.seconds(s.first),10);
    expect(p).toEqual(old);
  });
  it('explicitly includes silent switches without restoring a zero velocity or changing a saved mute',()=>{
    const p=example();
    p.tracks[0].muted=true;p.regions[1].muted=true;
    const old=structuredClone(p);
    const silent=planPhraseAudition(clips(p)),forced=planPhraseAudition(clips(p),true);
    expect(silent.voices).toBe(0);expect(silent.muted).toBe(5);
    expect(forced.voices).toBe(4);
    expect(forced.first).toBe(silent.first);
    expect(monitorNoteEvents(forced.preview).notes.map(n=>n.midi)).toEqual([61,73,64,73]);
    expect(planPhraseAudition(single(p,'a2'),true).voices).toBe(1);
    expect(planPhraseAudition(single(p,'zero'),true).voices).toBe(0);
    p.tracks[0].volume=0;
    expect(planPhraseAudition(single(p,'a2'),true).voices).toBe(0);
    p.tracks[0].volume=1;
    expect(p).toEqual(old);
  });
  it('respects a particular occurrence in a multi-roll even on a linked source; raw loop is ambiguous',()=>{
    const p=example(),s=clips(p),r=projectMultiRoll(p,new Set(['ra','rb']),'ra',s.visible)!;
    const ids=new Set([...r.byId].filter(([,v])=>v.original.id==='a1'||v.cycle===1).map(([id])=>id));
    const source:PhraseSource={...s,selection:{kind:'notes',primaryId:'ra',ids,roll:r}};
    const result=planPhraseAudition(source);
    expect(monitorNoteEvents(result.preview).notes.map(n=>n.absoluteTick)).toEqual([0,1440]);
    expect(()=>planPhraseAudition(single(p,'b1','rb'))).toThrow(/循环源/);
    expect(()=>planPhraseAudition({...source,project:structuredClone(p)})).toThrow(/来源/);
    expect(()=>planPhraseAudition(single(p,'cropped'))).toThrow(/片段/);
    expect(()=>planPhraseAudition({...source,visible:new Set([p.tracks[0].id])})).toThrow(/不可见/);
    expect(()=>planPhraseAudition({...source,selection:{kind:'clips',regions:new Set(['ra']),audio:new Set(['a'])}})).toThrow(/音频片段/);
  });
  it('preserves independent wet pan, a seconds-based tap after a tempo change, and GM kit monitoring',()=>{
    const p=example();
    p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',timeUnit:'seconds',
      interval:.75,tail:1.5,panAmount:.6,panMode:'right-left'};
    const a=planPhraseAudition(single(p,'a1')),timing=createTempoMap(a.preview);
    const events=monitorNoteEvents(a.preview).notes;
    expect(events.map(n=>timing.seconds(n.absoluteTick))).toEqual([0,.75,1.5]);
    expect(events.slice(1).map(n=>n.effectivePan)).toEqual([.6,-.6]);
    p.tracks[1].drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'map',trigger:73,notes:[
      {id:'hit1',instrumentId:'snare',midi:63,durationBeats:.125,offsetBeats:0,velocity:1},
      {id:'hit2',instrumentId:'hat',midi:67,durationBeats:.25,offsetBeats:.5,velocity:.3}]}]}];
    const kit=clips(p,['rb']);
    expect(planPhraseAudition(kit).voices).toBe(4);
    p.tracks[1].monitor={backend:'soundfont'};
    expect(planPhraseAudition(kit).voices).toBe(2);
    const native=planPhraseAudition(kit,false,true);
    expect(native.voices).toBe(4);
    expect(renderNoteEvents(native.preview).notes.map(n=>n.absoluteTick)).toEqual([0,480,960,1440]);
  });
  it('refuses excessive or stale requests before scheduling anything, rather than truncating',()=>{
    const p=example();
    p.regions[1].length=960*50000;
    expect(()=>planPhraseAudition(clips(p))).toThrow(/2048/);
    p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',timeUnit:'seconds',interval:.001,tail:10};
    expect(()=>planPhraseAudition(single(p,'a1'))).toThrow(/4096/);
    p.tracks[0].delay.interval=62;p.tracks[0].delay.tail=62;
    expect(()=>planPhraseAudition(single(p,'a1'))).toThrow(/60 秒/);
    p.patterns[0].notes[1].duration=960*300;
    expect(()=>planPhraseAudition(single(p,'a1'))).toThrow(/60 秒/);
    expect(()=>planPhraseAudition(single(p,'missing'))).toThrow(/来源/);
  });
});
