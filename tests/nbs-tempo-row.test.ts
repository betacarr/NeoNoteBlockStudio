import { describe, expect, it } from 'vitest';
import { fromArrayBuffer } from '@nbsjs/core';
import { createProject, newNote, newTrack, renderNoteEvents, validateProject } from '../src/core/project';
import { exportNbs, importNbs } from '../src/core/nbs';
import { openNbsx, saveNbsx } from '../src/core/container';
import { createDefaultDelay } from '../src/core/delay';
import type { Project } from '../src/core/types';

const label='Tempo Changer';
const rows=(bytes:Uint8Array)=>fromArrayBuffer(Uint8Array.from(bytes).buffer).layers.all.map(l=>({
  name:l.name,events:l.notes.getTicks.map(t=>[t,l.notes.all[t].instrument,l.notes.all[t].key,l.notes.all[t].pitch]),
}));
const read=(bytes:Uint8Array,grid:8|12=8,preserveLayers=true)=>importNbs(bytes,'Real.nbs',{grid,preserveLayers}).project;
const source=()=>{
  const p=createProject('Changes'),q=p.ppq;
  p.tempos=[{tick:0,bpm:120},{tick:q,bpm:150},{tick:2*q,bpm:90}];
  p.tracks[0].name='Live';
  p.patterns[0].notes=[newNote(0,65,120),newNote(q,66,120),newNote(3*q,67,120)];
  return p;
};
const original=()=>exportNbs(source(),5,'bpm-7.5').bytes;
const write=(p: Project)=>exportNbs(p,5,'bpm-7.5');

describe('functional controls cannot multiply blank rows on NBS round trips',()=>{
  for(const version of [4,5,6] as const) for(const grid of [8,12] as const) {
    it('reuses only the existing functional row through three NBSX edits v'+version+' / '+grid,()=>{
      const mode=grid===8?'bpm-7.5':'bpm-5';
      const p=source();p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',interval:.5,tail:1,panAmount:.5};
      let result=exportNbs(p,version,mode,{separateEchoLayers:true});
      const first=rows(result.bytes);
      expect(first.map(r=>r.name)).toEqual([label,'Dry - Live','Echo 1 - Live','Echo 2 - Live']);
      for(let round=1;round<=3;round++){
        const back=openNbsx(saveNbsx(read(result.bytes,grid))); validateProject(back);
        expect(back.tracks).toHaveLength(4);
        expect(renderNoteEvents(back).notes).toHaveLength(9);
        const before=structuredClone(back);
        result=exportNbs(back,version,mode);
        expect(rows(result.bytes)).toEqual(first);
        expect(back).toEqual(before);
      }
    });
  }

  it('updates the actual tempo map in place after editing and does not reconstitute stale control data',()=>{
    const p=read(original(),8,false);
    p.tempos[1].bpm=140;
    const result=rows(write(p).bytes);
    expect(result.map(l=>l.name)).toEqual([label,'Live']);
    expect(result[0].events.map(e=>[e[0],e[3]])).toEqual([[0,240],[8,280],[16,180]]);
    expect(read(write(p).bytes).tempos).toEqual(p.tempos);
    // With no changer to emit, the original editable placeholder survives.
    p.tempos.length=1;
    const flat=rows(write(p).bytes);
    expect(flat.map(l=>l.name)).toEqual([label,'Live']);
    expect(flat[0].events).toEqual([]);
  });

  it('never removes a musician’s own blank row, even one named Tempo Changer right next to the real control row',()=>{
    const p=source();
    const empty=newTrack(label);
    p.tracks.unshift(empty);
    const bytes=write(p).bytes;
    expect(rows(bytes).map(l=>l.name)).toEqual([label,label,'Live']);
    const again=rows(write(read(bytes)).bytes);
    expect(again).toEqual(rows(bytes));
    expect(again[1].events).toEqual([]);
  });

  it('does not reuse a holder based on its label, a silent render, or untrusted incomplete source metadata',()=>{
    const changes:((p:Project)=>void)[]=[
      p=>{p.provenance=undefined;},
      p=>{p.provenance!.metadata.functionalEvents=[];},
      p=>{p.provenance!.metadata.functionalEvents=[null];},
      p=>{p.provenance!.metadata.layerMapping=[];},
      p=>{p.provenance!.metadata.layerMapping=[null,null];},
      p=>{p.provenance!.metadata.custom=[];},
      p=>{p.provenance!.metadata.importGrid=100;},
      p=>{p.tracks[0].name='New row';},
      p=>{p.patterns[0].name='New pattern';},
      p=>{p.patterns[0].notes.push(newNote(0,70));},
      p=>{p.patterns[0].notes.push(newNote(0,70)); p.tracks[0].muted=true;},
      p=>{p.patterns[0].notes.push(newNote(p.ppq,71)); p.regions[0].length=p.ppq;},
      p=>{p.tracks[0].volume=.8;},
      p=>{p.tracks[0].color='#f1f2f3';},
      p=>{p.tracks[0].locked=true;},
      p=>{p.tracks[0].instrumentId='bell';},
      p=>{p.tracks[0].delay=createDefaultDelay();},
      p=>{p.regions[0].start=1;},
      p=>{p.arrangementTrackGroups=[{id:'g',name:'Group',collapsed:true,trackIds:p.tracks.map(t=>t.id)}];},
      p=>{p.regions.push({...p.regions[0],id:'another',trackId:p.tracks[1].id});},
      p=>{p.tracks.reverse();},
    ];
    for(const change of changes){
      const p=read(original());change(p);const before=structuredClone(p);
      const result=rows(write(p).bytes);
      expect(result.map(r=>r.name),String(change)).toEqual([label,...p.tracks.map(t=>t.name)]);
      expect(p).toEqual(before);
    }
  });
});
