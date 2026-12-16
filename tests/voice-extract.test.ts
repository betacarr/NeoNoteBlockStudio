import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { createProject, newTrack, newNote, renderNoteEvents, validateProject } from '../src/core/project';
import { projectMultiRoll } from '../src/core/multi-roll';
import { noteScopeSource, planNoteSelection } from '../src/core/note-filter';
import { planVoiceExtraction, commitVoiceExtraction, type VoiceMode, type VoiceSplit } from '../src/core/voice-extract';
import { saveNbsx, openNbsx } from '../src/core/container';
import { exportMidi, importMidi, originalMidi } from '../src/core/midi';
import type { Project } from '../src/core/types';
import { expressionFixture, midiEnd, smf } from './fixtures/midi';

const n=(id:string,tick:number,midi:number)=>({...newNote(tick,midi,120),id});
function fixture() {
  const p=createProject();
  p.tracks=Array.from({length:4},(_,i)=>({...newTrack('T'+i,i),id:'t'+i,pan:i*.08,volume:1-i*.05}));
  p.tracks[3].locked=true;
  p.tempos.push({tick:4120,bpm:90});
  p.arrangementTrackGroups=[{id:'g',name:'Group',trackIds:['t0','t2'],collapsed:false}];
  p.patterns=[
    [n('low',240,60),{...n('high',240,72),duration:4500,pan:.2,detune:20,velocity:.3,height:5}],
    [n('a',0,51),n('b',0,68)], [n('c',0,65),n('d',0,75)], [n('lock',0,74)],
    [n('second',0,66),n('top2',0,76)],
  ].map((notes,i)=>({id:'p'+i,name:'P'+i,length:4800,notes}));
  p.regions=p.patterns.map((pat,i)=>({id:'r'+i,trackId:'t'+(i%4),patternId:pat.id,
    start:i*1200,offset:i===0 ? 240 : 0,length:3840,loop:false}));
  return validateProject(p);
}
function source(p:Project,names:string[],primary=p.regions[0].id,multi=true) {
  const {visible,editable}=arrangementTrackVisibility(p);
  const roll=multi ? projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),primary,visible) : undefined;
  const ids=new Set(roll ? [...roll.byId].filter(([,hit])=>names.includes(hit.original.id)).map(([id])=>id) : names);
  return noteScopeSource(p,primary,ids,editable,roll);
}
function extract(p:Project,ids:string[],mode:VoiceMode='move',split:VoiceSplit='voice',name='') {
  const plan=planVoiceExtraction(source(p,ids),mode,split);
  return produce(p,d=>{commitVoiceExtraction(d,plan,name);});
}
function sound(p:Project) {
  return renderNoteEvents(p,true).notes.map(n=>[n.absoluteTick,n.duration,n.midi,n.effectiveInstrument,
    n.gain,n.effectivePan,n.detune,n.height]).sort();
}
function smfEvents(p:Project) {
  const midi=parseMidi(exportMidi(p).bytes);
  return midi.tracks.map(track=>{
    let tick=0;
    return track.map(e=>({...e,tick:tick+=e.deltaTime})).filter(e=>e.type!=='trackName');
  });
}

describe('piano-roll selection to independent voice tracks',()=>{
  it('retains muted occurrence state separately when copying or moving across regions',()=>{
    const p=fixture();p.regions[0].muted=true;
    for(const mode of ['move','copy'] as const){
      const result=extract(p,['high','top2'],mode);
      expect(result.regions.slice(-2).map(r=>!!r.muted)).toEqual([true,false]);
      expect(renderNoteEvents(result).notes.some(n=>n.midi===72)).toBe(false);
    }
  });
  it('moves one voice per source, keeping original timing, sustain tails, unrelated tracks and selection partition',()=>{
    const p=fixture(),before=structuredClone(p), soundBefore=sound(p);
    const scopes=source(p,[]);
    const notes=planNoteSelection(scopes,{mode:'replace',scope:'roll',rule:{kind:'highest',includeSingle:false}}).next;
    const chosen=noteScopeSource(p,'r0',notes,arrangementTrackVisibility(p).editable,scopes.roll);
    const plan=planVoiceExtraction(chosen,'move','voice');
    expect(plan.parts.map(s=>[s.track.id,s.count,s.clips.size])).toEqual([['t0',2,2],['t1',1,1],['t2',1,1]]);
    const next=produce(p,d=>{commitVoiceExtraction(d,plan);});
    expect(p).toEqual(before);
    expect(sound(next)).toEqual(soundBefore);
    expect(next.tracks.slice(0,4)).toEqual(p.tracks);
    expect(next.regions.slice(0,5)).toEqual(p.regions);
    expect(next.patterns.slice(0,5).map(p=>p.notes.map(n=>n.id))).toEqual([['low'],['a'],['c'],['lock'],['second']]);
    expect(next.regions[5]).toMatchObject({offset:240,length:3840,start:0});
    expect(next.tracks[4]).toMatchObject({pan:0,volume:1,midiChannel:0});
    expect(next.arrangementTrackGroups![0].trackIds).toEqual(['t0',next.tracks[4].id,'t2',next.tracks[6].id]);
    expect(next.tempos).toEqual(p.tempos);
    const reopened=openNbsx(saveNbsx(next));
    expect(reopened.patterns).toEqual(next.patterns);
    expect(reopened.arrangementTrackGroups).toEqual(next.arrangementTrackGroups);
    expect(sound(reopened)).toEqual(soundBefore);
  });
  it('copies with fresh identities and unused non-GM-drum channels, preserving the full source',()=>{
    const p=fixture();
    p.patterns[0].notes[1].midiSource={onOrder:3,offOrder:4,offSourceTrack:0,releaseVelocity:7};
    const copy=extract(p,['high','b','top2'],'copy','voice','melody');
    expect(copy.patterns.slice(0,5)).toEqual(p.patterns);
    expect(copy.tracks.slice(4).map(t=>t.midiChannel)).toEqual([4,5]);
    expect(copy.patterns[5].notes[0].id).not.toBe('high');
    expect(copy.patterns[5].notes[0].midiSource).toEqual({onOrder:3,offOrder:4,releaseVelocity:7});
    expect(copy.tracks[4].name).toBe('melody · T0 · 声部');
    expect(sound(copy)).toHaveLength(sound(p).length+3);
    expect(validateProject(copy)).toBe(copy);
  });
  it('demixes by exact key without crossing source tracks; keeps empty source clips in place',()=>{
    const p=fixture();p.patterns[1].notes[1].midi=72;
    const next=extract(p,['low','high','b'],'move','key');
    expect(next.tracks.slice(4).map(t=>t.name)).toEqual(['T0 · C5 (72)','T0 · C4 (60)','T1 · C5 (72)']);
    expect(next.patterns[0].notes).toEqual([]);
    expect(next.regions[0]).toEqual(p.regions[0]);
    expect(sound(next)).toEqual(sound(p));
  });
  it('refuses partial selections including protected or stale aliases, including a new hidden mirror',()=>{
    for (const category of ['locked','hidden','loop','shared','silent','crop']) {
      const p=fixture();
      if (category==='locked')p.tracks[0].locked=true;
      if (category==='hidden')p.arrangementTrackGroups![0].collapsed=true;
      if (category==='loop')p.regions[0].loop=true;
      if (category==='shared')p.regions[3].patternId='p0';
      if (category==='silent')p.patterns[0].notes[1].velocity=0;
      if (category==='crop')p.regions[0].offset=360;
      const before=structuredClone(p), single=source(p,['high'],'r0',false);
      expect(()=>planVoiceExtraction(single,'move','voice')).toThrow(/锁定|范围外/);
      expect(p).toEqual(before);
    }
    const p=fixture(),plan=planVoiceExtraction(source(p,['high','b']),'move','voice');
    expect(()=>produce(p,d=>{d.tracks[1].locked=true;commitVoiceExtraction(d,plan);})).toThrow(/变化/);
    expect(()=>produce(p,d=>{commitVoiceExtraction(d,plan,'x'.repeat(51));})).toThrow(/名称/);
    expect(p.tracks).toHaveLength(4);
  });
  it('refuses unsafe full-channel re-use or uncertain MIDI expression routing',()=>{
    const p=fixture();
    for(let i=4;i<16;i++)p.tracks.push(newTrack('reserved'+i,i));
    expect(()=>extract(p,['a'],'copy')).toThrow(/独立 MIDI 通道/);
    expect(extract(p,['a']).tracks[16].midiChannel).toBe(1);
    p.patterns[1].midiEvents=[{id:'cc',tick:0,order:1,event:{type:'controller',channel:1,controllerType:7,value:110,deltaTime:0}}];
    expect(()=>extract(p,['a'])).toThrow(/控制消息/);
    const legacy=structuredClone(p); legacy.tracks[0].sourceMidiTrack=1;
    expect(()=>extract(legacy,['high'])).toThrow(/旧版 MIDI/);
  });
  it('blocks ambiguous controls on another track, standard GM copy and selected off-clip onsets',()=>{
    const p=fixture();p.tracks[0].midiChannel=1;
    p.patterns[1].midiEvents=[{id:'pedal',tick:0,order:0,event:{type:'controller',channel:1,controllerType:64,value:127,deltaTime:0}}];
    expect(()=>extract(p,['high'])).toThrow(/控制消息/);
    const q=fixture();q.tracks[0].midiChannel=9;
    expect(()=>extract(q,['high'],'copy')).toThrow(/10 通道/);
    expect(extract(q,['high']).tracks.at(-1)?.midiChannel).toBe(9);
  });
  it('retains a 32-track arrangement and 16k source notes without sampling',()=>{
    const p=createProject();
    p.tracks=Array.from({length:32},(_,i)=>({...newTrack('T'+i,i),id:'t'+i}));
    p.patterns=p.tracks.map((t,i)=>({id:'pat'+i,name:t.name,length:64*960,
      notes:Array.from({length:512},(_,j)=>n('n'+i+':'+j,120*j,50+j%20))}));
    p.regions=p.patterns.map((a,i)=>({id:'r'+i,trackId:'t'+i,patternId:a.id,start:0,length:a.length,offset:0,loop:false}));
    const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),'r0')!;
    const ids=new Set([...roll.byId].filter(([,h])=>h.original.tick%240===0).map(([id])=>id));
    const s=noteScopeSource(p,'r0',ids,arrangementTrackVisibility(p).editable,roll);
    const plan=planVoiceExtraction(s,'move','voice');
    const out=produce(p,d=>{commitVoiceExtraction(d,plan);});
    expect(out.tracks).toHaveLength(64);
    expect(out.patterns.every(p=>p.notes.length===256)).toBe(true);
    expect(new Set(out.patterns.flatMap(p=>p.notes.map(n=>n.id))).size).toBe(16384);
    expect(out.tracks.slice(0,32)).toEqual(p.tracks);
  });
  it('preserves source MIDI controller timing and reassembles imported notes in the original stream',()=>{
    const bytes=expressionFixture(),p=importMidi(bytes,'cc.mid').project;
    const before=smfEvents(p);
    const id=p.patterns[0].notes[0].id;
    const next=extract(p,[id]);
    expect(next.patterns[0].notes).toHaveLength(0);
    expect(next.patterns[0].midiEvents).toEqual(p.patterns[0].midiEvents);
    expect(next.patterns[1].midiEvents?.map(e=>e.event.type)).toEqual(['endOfTrack']);
    expect(smfEvents(next)).toEqual(before);
    expect(originalMidi(next)!.bytes).toEqual(bytes);
    expect(()=>extract(p,[id],'copy')).toThrow(/同通道/);
  });
  it('keeps a cross-track note-off routed to the original SMF track and does not copy controllers',()=>{
    const bytes=smf([[0,144,60,100,0,144,64,95,80,128,60,39,...midiEnd],
      [40,176,11,96,60,128,64,63,...midiEnd]]);
    const p=importMidi(bytes,'route.mid').project;
    const hit=p.patterns[0].notes.find(n=>n.midi===64)!;
    expect(hit.midiSource?.offSourceTrack).toBe(1);
    const next=extract(p,[hit.id]);
    expect(smfEvents(next)).toEqual(smfEvents(p));
    expect(originalMidi(next)!.bytes).toEqual(bytes);
  });
  it('preserves imported GM channel 10, including drum note-offs; refuses overlapping copy',()=>{
    const bytes=smf([[0,153,36,96,0,153,38,90,48,137,36,17,0,137,38,27,...midiEnd]],0);
    const p=importMidi(bytes,'drums.mid').project;
    const ids=[p.patterns[0].notes[0].id],next=extract(p,ids);
    expect(smfEvents(next)).toEqual(smfEvents(p));
    expect(next.tracks[1].midiChannel).toBe(9);
    expect(()=>extract(p,ids,'copy')).toThrow(/10 通道/);
  });
  it('keeps multi-hit drum triggers intact, maps each pitch as one voice, and catches export exhaustion',()=>{
    const p=createProject(), t=p.tracks[0];
    t.drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[36,38].map(trigger=>({id:'k'+trigger,trigger,name:'Hit '+trigger,
      notes:[0,1].map(i=>({id:'n'+trigger+'-'+i,midi:66+i,instrumentId:'snare',durationBeats:.1,
        offsetBeats:i*.25,velocity:.7}))}))}];
    p.patterns[0].notes=[n('kick',0,36),n('snare-key',240,38)];
    const next=extract(p,['kick'],'move','key');
    expect(next.tracks[1]).toMatchObject({drumPresetId:'kit'});
    expect(next.tracks[1].name).toContain('Hit 36');
    expect(next.patterns[1].notes.map(n=>n.midi)).toEqual([36]);
    expect(sound(next)).toEqual(sound(p));
    expect(smfEvents(next).flat().filter(e=>e.type==='noteOn')).toHaveLength(4);
    const crowded=structuredClone(p);
    for(const i of [...Array(15).keys()].filter(i=>i!==9))
      crowded.tracks.push({...newTrack('trk'+i),midiChannel:i});
    expect(smfEvents(crowded).flat().filter(e=>e.type==='noteOn')).toHaveLength(4);
    expect(()=>extract(crowded,['kick'])).toThrow(/映射将超过/);
  });
});
