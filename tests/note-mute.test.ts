import {describe,expect,it} from 'vitest';
import {produce} from 'immer';
import {parseMidi} from 'midi-file';
import {arrangementTrackVisibility} from '../src/core/arrangement-track-visibility';
import {createAuditionProject} from '../src/core/audition-project';
import {openNbsx,saveNbsx} from '../src/core/container';
import {createDefaultDelay} from '../src/core/delay';
import {notePropertiesEqual} from '../src/core/editor-commands';
import {exportMidi} from '../src/core/midi';
import {projectMultiRoll,commitMultiRoll} from '../src/core/multi-roll';
import {exportNbs,importNbs} from '../src/core/nbs';
import {noteMutePlan} from '../src/core/note-mute';
import {noteScopeSource,planNoteSelection} from '../src/core/note-filter';
import {createNoteClipboard,planNotePaste} from '../src/core/note-clipboard';
import {createProject,newNote,newTrack,flattenNotes,renderNoteEvents,validateProject,hasMutedNotes} from '../src/core/project';
import {monitorNoteEvents} from '../src/audio/backends/instrument';
import type {Project} from '../src/core/types';

function lesson() {
  const p=createProject();
  p.tracks.push(newTrack('Second',1,'bell'));
  p.patterns[0].notes=[{...newNote(240,61),id:'offscreen'},
    {...newNote(960,68,700),id:'x',velocity:.31,detune:12,pan:-.2,height:1,
      midiSource:{onOrder:1,offOrder:2,releaseVelocity:9}},
    {...newNote(960,68,400),id:'unison',velocity:.76}];
  p.patterns.push({id:'p1',name:'Second melody',length:3840,
    notes:[{...newNote(0,89),id:'y',velocity:.86},{...newNote(1920,90),id:'z'}]});
  Object.assign(p.regions[0],{id:'r0',offset:480,length:3360});
  p.regions.push({...p.regions[0],trackId:p.tracks[1].id,id:'r1',patternId:'p1',offset:0,start:480});
  return validateProject(p);
}
function apply(p:Project,names:string[]) {
  const {editable,visible}=arrangementTrackVisibility(p);
  const roll=projectMultiRoll(p,new Set(['r0','r1']),'r0',visible)!;
  const ids=new Set([...roll.byId].filter(([,v])=>names.includes(v.original.id)).map(([id])=>id));
  const plan=noteMutePlan(p,'r0',ids,editable,roll);
  return produce(p,d=>{commitMultiRoll(d,roll,plan.edit(roll.pattern.notes),ids);});
}

describe('non-destructive note mute',()=>{
  it('targets only two specific source IDs across a crop and ties, keeps expression, and roundtrips',()=>{
    const p=lesson(), muted=apply(p,['x','y']);
    const want=structuredClone(p);
    want.patterns[0].notes[1].muted=true;want.patterns[1].notes[0].muted=true;
    expect(muted).toEqual(want);
    expect(notePropertiesEqual(muted.patterns[0].notes[1],p.patterns[0].notes[1])).toBe(false);
    expect(hasMutedNotes(muted)).toBe(true);
    expect(flattenNotes(muted).map(n=>n.id)).toEqual(['unison','z']);
    expect(flattenNotes(muted,true).map(n=>n.id)).toEqual(['x','unison','y','z']);
    const saved=openNbsx(saveNbsx(muted));
    expect(saved.patterns).toEqual(want.patterns);
    expect(apply(saved,['x','y']).patterns).toEqual(p.patterns);
    const midi=exportMidi(muted),nbs=exportNbs(muted,5,'bpm-7.5');
    expect(midi.bytes).toEqual(exportMidi(p).bytes);
    expect(midi.diagnostics.filter(d=>d.code==='midi-muted-notes')).toHaveLength(1);
    expect(parseMidi(midi.bytes).tracks.flat().filter(e=>e.type==='noteOn')).toHaveLength(4);
    expect(nbs.diagnostics.filter(d=>d.code==='nbs-muted-notes')).toHaveLength(1);
    expect(flattenNotes(importNbs(nbs.bytes,'out.nbs').project).map(n=>n.midi)).toEqual([68,90]);
  });
  it('retains independent note and region states; a deliberate key preview remains available',()=>{
    const p=lesson(); p.regions[1].muted=true;
    const muted=apply(p,['x','y']);
    expect(flattenNotes(muted).map(n=>n.id)).toEqual(['unison']);
    const full=apply(muted,['x','y']);
    expect(full).toEqual(p);
    const note=muted.patterns[0].notes[1];
    const audition=createAuditionProject(muted,muted.tracks[0],note.midi,note);
    expect(flattenNotes(audition).map(n=>n.velocity)).toEqual([.31]);
    expect(note.muted).toBe(true);
  });
  it('never uses zero velocity as the mute bit, even if edited while muted',()=>{
    const p=lesson();
    p.patterns[0].notes[1].velocity=0;
    const first=apply(p,['x']), changed=apply(first,['x','y']);
    expect(changed.patterns[0].notes[1]).toMatchObject({velocity:0,muted:true});
    expect(changed.patterns[1].notes[0].muted).toBe(true);
    const modified=structuredClone(changed);modified.patterns[1].notes[0].velocity=.49;
    const full=apply(modified,['x','y']);
    expect(full.patterns[0].notes[1].velocity).toBe(0);
    expect(full.patterns[1].notes[0].velocity).toBe(.49);
    expect(hasMutedNotes(full)).toBe(false);
    const bad=structuredClone(p);
    Object.assign(bad.patterns[0].notes[0],{muted:'false'});
    expect(()=>validateProject(bad)).toThrow(/静音/);
  });
  it('keeps muted note state through paste, and never treats a new muted layer as a duplicate of its audible partner',()=>{
    const p=lesson(), track=p.tracks[0].id, n=p.patterns[0].notes[2];
    p.patterns[0].notes=[n,{...n,id:'m',muted:true},{...n,id:'m2',muted:true}];
    const s=noteScopeSource(p,'r0',new Set(),arrangementTrackVisibility(p).editable);
    const plan=planNoteSelection(s,{scope:'primary',mode:'replace',rule:{kind:'duplicates'}});
    expect([...plan.next]).toEqual(['m2']);
    const copied=createNoteClipboard(p,p.patterns[0].notes,track,1);
    const pasted=planNotePaste(p,copied,1920,track,1);
    expect(pasted.notes.map(x=>x.muted)).toEqual([undefined,true,true]);
  });
  it('rejects the whole edit for stale, linked, looping, folded, filtered, cropped or locked participants',()=>{
    for(const bad of ['linked','loop','folded','locked','filtered','crop','stale']){
      const p=lesson();
      if(bad==='linked')p.regions.push({...p.regions[1],id:'other',start:5760});
      if(bad==='loop')p.regions[1].loop=true;
      if(bad==='folded')p.arrangementTrackGroups=[{id:'g',name:'Folder',trackIds:p.tracks.map(t=>t.id),collapsed:true}];
      if(bad==='locked')p.tracks[1].locked=true;
      const saved=structuredClone(p),{editable}=arrangementTrackVisibility(p,bad==='filtered'?'harp':'');
      const roll=projectMultiRoll(p,new Set(['r0','r1']),'r0')!;
      const ids=new Set([...roll.byId].filter(([,v])=>['x','y'].includes(v.original.id)).map(([id])=>id));
      if(bad==='stale')ids.add('gone');
      expect(()=>bad==='crop' ? noteMutePlan(p,'r0',new Set(['x','offscreen']),editable)
        :noteMutePlan(p,'r0',ids,editable,roll)).toThrow();
      expect(p).toEqual(saved);
    }
  });
  it('filters the whole drum trigger including delay and keeps the original drum MIDI',()=>{
    const p=createProject();p.tracks[0].drumPresetId='kit';
    p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',interval:.25,tail:.5};
    p.drumPresets=[{id:'kit',name:'Test',mappings:[{id:'x',trigger:42,notes:[
      {id:'h',midi:67,instrumentId:'snare',offsetBeats:0,durationBeats:.25,velocity:.4},
      {id:'h2',midi:69,instrumentId:'snare',offsetBeats:.125,durationBeats:.125,velocity:.3}]}]}];
    p.patterns[0].notes=[{...newNote(0,42),id:'a'},{...newNote(1920,42),id:'b'}];
    const before=exportMidi(p);
    const plan=noteMutePlan(p,p.regions[0].id,new Set(['a']),arrangementTrackVisibility(p).editable);
    p.patterns[0].notes=plan.edit(p.patterns[0].notes);
    const live=monitorNoteEvents(p,true);
    expect(live.notes).toHaveLength(6);
    expect(live.notes.every(n=>n.drumSource?.noteId==='b')).toBe(true);
    expect(renderNoteEvents(p,true).notes).toHaveLength(12);
    expect(exportMidi(p).bytes).toEqual(before.bytes);
    expect(exportMidi(p).diagnostics.filter(d=>d.code==='midi-muted-notes')).toHaveLength(1);
  });
});
