import {describe,expect,it} from 'vitest';
import {produce} from 'immer';
import {parseMidi} from 'midi-file';
import {createProject,flattenNotes,newNote,newTrack,projectEnd,renderNoteEvents,validateProject} from '../src/core/project';
import {createDefaultDelay} from '../src/core/delay';
import {setRegionMute} from '../src/core/region-mute';
import {monitorNoteEvents} from '../src/audio/backends/instrument';
import {exportMidi} from '../src/core/midi';
import {exportNbs,importNbs} from '../src/core/nbs';
import {saveNbsx,openNbsx} from '../src/core/container';
import {splitRegionGroup} from '../src/core/region-split';
import {planRegionJoin,commitRegionJoin} from '../src/core/region-join';
import {planRegionRepeat,commitRegionRepeat} from '../src/core/region-repeat';
import {createRegionClipboard,planRegionPaste} from '../src/core/region-clipboard';

function score() {
  const p=createProject();
  p.patterns[0].notes=[newNote(0,66),newNote(2400,67)];
  p.regions[0].id='a';
  p.regions.push({...p.regions[0],start:3840,id:'b'});
  return p;
}
const only=new Set(['a']), both=new Set(['a','b']);

describe('arrangement occurrence mute',()=>{
  it('silences one cropped loop and all its wet taps while preserving the linked source and period',()=>{
    const p=score();
    p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',interval:.25,tail:.5};
    Object.assign(p.regions[1],{offset:2400,length:7680,loop:true});
    const muted=produce(p,d=>setRegionMute(d,new Set(['b']),true));
    expect(muted.patterns).toBe(p.patterns);
    expect(muted.tracks).toBe(p.tracks);
    expect(flattenNotes(muted).map(n=>n.absoluteTick)).toEqual([0,2400]);
    expect(flattenNotes(muted,true).map(n=>n.absoluteTick)).toEqual([0,2400,3840,5280,7680,9120]);
    const audible=renderNoteEvents(muted).notes;
    expect(audible).toHaveLength(6);
    expect(audible).toEqual(renderNoteEvents(p).notes.filter(n=>n.regionId==='a'));
    expect(monitorNoteEvents(muted,true).notes).toEqual(audible);
    expect(projectEnd(muted)).toBe(projectEnd(p));
    expect(openNbsx(saveNbsx(muted)).regions).toEqual(muted.regions);
    expect(produce(muted,d=>setRegionMute(d,new Set(['b']),false))).toEqual(p);
  });
  it('exports only audible occurrences in NBS and all original note pairs in standard MIDI with diagnostics',()=>{
    const p=score();
    const before=exportMidi(p);
    setRegionMute(p,only,true);
    const nbs=exportNbs(p,5,'bpm-7.5'), midi=exportMidi(p);
    expect(nbs.diagnostics.filter(d=>d.code==='nbs-muted-regions')).toHaveLength(1);
    expect(midi.diagnostics.filter(d=>d.code==='midi-muted-regions')).toHaveLength(1);
    expect(midi.bytes).toEqual(before.bytes);
    expect(parseMidi(midi.bytes).tracks.flat().filter(e=>e.type==='noteOn')).toHaveLength(4);
    expect(flattenNotes(importNbs(nbs.bytes,'after.nbs').project).map(n=>n.midi)).toEqual([66,67]);
    setRegionMute(p,both,true);
    expect(flattenNotes(importNbs(exportNbs(p,5,'bpm-7.5').bytes,'all.nbs').project)).toEqual([]);
    expect(exportMidi(p).bytes).toEqual(before.bytes);
  });
  it('filters explicitly muted drum occurrences before mapping, even for live GM monitoring',()=>{
    const p=score();
    p.tracks[0].drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Drums',mappings:[{id:'h',trigger:42,notes:[
      {id:'h1',midi:65,instrumentId:'snare',offsetBeats:0,durationBeats:.125,velocity:1},
      {id:'h2',midi:67,instrumentId:'snare',offsetBeats:.125,durationBeats:.125,velocity:.5}]}]}];
    p.patterns[0].notes=[newNote(0,42)];
    const before=exportMidi(p);
    setRegionMute(p,only,true);
    expect(monitorNoteEvents(p,true).notes.map(n=>n.absoluteTick)).toEqual([3840,3960]);
    expect(exportMidi(p).bytes).toEqual(before.bytes);
    expect(exportMidi(p).diagnostics.filter(d=>d.code==='midi-muted-regions')).toHaveLength(1);
    p.tracks[0].monitor={backend:'soundfont'};p.tracks[0].muted=true;
    expect(monitorNoteEvents(p).notes).toEqual([]);
    expect(monitorNoteEvents(p,true).notes.map(n=>[n.midi,n.absoluteTick])).toEqual([[42,3840]]);
  });
  it('preflights the full selection and rejects missing, folded, filtered, locked or audio targets atomically',()=>{
    for (const bad of ['stale','folded','filtered','locked','audio']) {
      const p=score();
      const t=newTrack('Other',1,'bass'); p.tracks.push(t,newTrack('Member',2));
      p.regions[1].trackId=t.id;
      if(bad==='locked')t.locked=true;
      if(bad==='audio')t.kind='audio';
      if(bad==='folded')p.arrangementTrackGroups=[{id:'g',name:'Group',trackIds:[t.id,p.tracks[2].id],collapsed:true}];
      const saved=structuredClone(p);
      expect(()=>setRegionMute(p,bad==='stale'?new Set(['a','missing']):both,true,bad==='filtered'?'harp':'')).toThrow();
      expect(p).toEqual(saved);
    }
    const p=score();
    expect(()=>setRegionMute(p,new Set(),true)).toThrow();
    Object.assign(p.regions[0],{muted:'false'});
    expect(()=>validateProject(p)).toThrow(/静音/);
  });
  it('carries through clip split, linked and independent repeats, paste, and refuses a mixed-state join',()=>{
    const p=score();
    setRegionMute(p,only,true);
    expect(()=>planRegionJoin(p,both)).toThrow(/静音/);
    const split=produce(structuredClone(p),d=>{splitRegionGroup(d,only,1920);});
    expect(split.regions.filter(r=>r.muted)).toHaveLength(2);
    expect(flattenNotes(split).map(n=>n.absoluteTick)).toEqual([3840,6240]);
    const paste=planRegionPaste(p,createRegionClipboard(p,only,1,'a'),7680,p.tracks[0].id,1);
    expect(paste.regions[0].muted).toBe(true);
    setRegionMute(p,both,true);
    for (const mode of ['linked','independent'] as const) {
      const plan=planRegionRepeat(p,both,{mode,range:'selection',copies:2});
      const result=produce(p,d=>{commitRegionRepeat(d,plan);});
      expect(result.regions).toHaveLength(6);
      expect(result.regions.every(r=>r.muted)).toBe(true);
      expect(flattenNotes(result)).toHaveLength(0);
    }
    const join=planRegionJoin(p,both);
    const joined=produce(p,d=>{commitRegionJoin(d,join,true);});
    expect(joined.regions).toHaveLength(1);
    expect(joined.regions[0].muted).toBe(true);
    expect(flattenNotes(joined)).toHaveLength(0);
    expect(flattenNotes(joined,true).map(n=>n.absoluteTick)).toEqual([0,2400,3840,6240]);
  });
});
