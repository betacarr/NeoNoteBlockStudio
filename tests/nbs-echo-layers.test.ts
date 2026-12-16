import { describe, expect, it } from 'vitest';
import { fromArrayBuffer } from '@nbsjs/core';
import { importNbs, exportNbs, type NbsExportOptions } from '../src/core/nbs';
import { createDefaultDelay } from '../src/core/delay';
import { createProject, newNote, newTrack, renderNoteEvents, validateProject } from '../src/core/project';
import { openNbsx, saveNbsx } from '../src/core/container';
import { exportMidi } from '../src/core/midi';
import { nbsFixture } from './fixtures/nbs-interop';

const layout = { separateEchoLayers:true } as const;
const read=(bytes:Uint8Array)=>fromArrayBuffer(Uint8Array.from(bytes).buffer);
const sound=(bytes:Uint8Array)=>read(bytes).layers.all.flatMap(l=>l.notes.getTicks.map(tick=>{
  // Independent OpenNBS layer + note formulas, values relative to center.
  const n=l.notes.all[tick];
  if (n.velocity===undefined || l.volume===undefined || n.panning===undefined || l.stereo===undefined)
    throw new Error('wire reader omitted note or layer mix');
  return [tick,n.instrument,n.key,n.pitch,n.velocity*l.volume/100,
    l.stereo===0 ? n.panning : (l.stereo+n.panning)/2];
})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));

function sample() {
  const p=createProject('echo layout');
  p.tempos=[{tick:0,bpm:120}];
  p.tracks[0].name='Lead';
  p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',tail:3/8,interval:1/8,
    wet:1,feedback:.5,panAmount:.5};
  p.patterns[0].notes=[{...newNote(0,66,120),velocity:.8,detune:-13}];
  return p;
}

describe('OpenNBS editable echo layout',()=>{
  it.each([4,5,6] as const)('v%s: one dry row, three actual echo rows, calculated mix equals compact export',version=>{
    const p=sample(),before=structuredClone(p),midi=exportMidi(p).bytes;
    const compact=exportNbs(p,version,'bpm-7.5');
    const off=exportNbs(p,version,'bpm-7.5',{separateEchoLayers:false});
    expect(off).toEqual(compact);expect(read(compact.bytes).layers.all).toHaveLength(1);
    const split=exportNbs(p,version,'bpm-7.5',layout);
    expect(split.diagnostics.map(d=>d.code)).toContain('nbs-delay-layers');
    const rows=read(split.bytes).layers.all;
    expect(rows.map(l=>l.name)).toEqual(['Dry - Lead','Echo 1 - Lead','Echo 2 - Lead','Echo 3 - Lead']);
    expect(rows.map(l=>l.notes.getTicks)).toEqual([[0],[1],[2],[3]]);
    expect(rows.map(l=>[l.volume,l.stereo])).toEqual([[100,0],[40,-100],[20,100],[10,-100]]);
    expect(rows.map((l,i)=>[l.notes.all[i].velocity,l.notes.all[i].panning])).toEqual([[80,0],[100,0],[100,0],[100,0]]);
    expect(sound(split.bytes)).toEqual(sound(compact.bytes));
    expect(sound(split.bytes)).toEqual([[0,0,45,-13,80,0],[1,0,45,-13,40,-50],[2,0,45,-13,20,50],[3,0,45,-13,10,-50]]);
    const loaded=importNbs(split.bytes,'dry-and-echo.nbs',{grid:8,preserveLayers:true}).project;
    validateProject(loaded);expect(loaded.tracks).toHaveLength(4);
    expect(loaded.tracks.every(t=>!t.delay)).toBe(true);
    const saved=openNbsx(saveNbsx(loaded));
    const audible=renderNoteEvents(saved);
    expect(audible.generated).toBe(0);
    expect(audible.notes.map(n=>[n.absoluteTick,n.gain,n.effectivePan])).toEqual([
      [0,.8,0],[120,.4,-.5],[240,.2,.5],[360,.1,-.5],
    ]);
    // Moving the second echo layer's fader must affect it alone.
    saved.tracks[2].volume=.6;
    expect(renderNoteEvents(saved).notes.map(n=>n.gain)).toEqual([.8,.4,.6,.1]);
    expect(p).toEqual(before);expect(exportMidi(p).bytes).toEqual(midi);
  });

  it('does not combine same-time dry, echo and collision lanes, even at a quantized tie',()=>{
    const p=sample();p.patterns[0].notes.push({...p.patterns[0].notes[0],id:'same',tick:1},{...newNote(120,67),velocity:.35});
    const compact=exportNbs(p,5,'bpm-7.5');
    const split=exportNbs(p,5,'bpm-7.5',layout);
    const rows=read(split.bytes).layers.all;
    expect(rows.map(l=>l.name)).toEqual(['Dry','Echo 1','Echo 2','Echo 3'].flatMap(n=>[n+' - Lead',n+' [2] - Lead']));
    expect(rows.map(l=>l.notes.getTicks)).toEqual([[0,1],[0],[1,2],[1],[2,3],[2],[3,4],[3]]);
    expect(sound(split.bytes)).toHaveLength(12);expect(sound(split.bytes)).toEqual(sound(compact.bytes));
    expect(rows[2].volume).toBe(100);expect(rows[2].notes.all[1].velocity).toBe(40);
    expect(rows[2].notes.all[2].velocity).toBe(18);
  });

  it('keeps wide, varying pans and velocities and zero amplitudes on individual wet notes',()=>{
    const p=sample();p.tracks[0].delay!.panAmount=.8;
    p.patterns[0].notes.push({...newNote(120,63),velocity:.8,pan:.3});
    const split=exportNbs(p,5,'bpm-7.5',layout), rows=read(split.bytes).layers.all;
    expect(rows).toHaveLength(4);expect(rows[1].stereo).toBe(0);
    expect([rows[1].notes.all[1].panning,rows[1].notes.all[2].panning]).toEqual([-80,-50]);
    expect(rows[2].stereo).toBe(0);expect(rows[2].notes.all[2].panning).toBe(80);
    expect(sound(split.bytes)).toEqual(sound(exportNbs(p,5,'bpm-7.5').bytes));
    p.tracks[0].delay!.wet=.001;p.patterns[0].notes.length=1;
    const quiet=exportNbs(p,5,20,layout);
    expect(quiet.diagnostics.map(d=>d.code)).toContain('nbs-delay-volume-quantization');
    const muted=read(quiet.bytes).layers.all[1];
    expect(muted.volume).toBe(100);expect(muted.notes.all[muted.notes.getTicks[0]].velocity).toBe(0);
    expect(sound(quiet.bytes)).toEqual(sound(exportNbs(p,5,20).bytes));
  });

  it('keeps looping custom-instrument seconds-based echoes, functional tempo order, unrelated and muted tracks',()=>{
    const p=importNbs(nbsFixture({version:5,layers:[{name:'Marimba'},{name:'Other'},{name:'Off',locked:true}],
      custom:[{name:'Marimba',soundFile:'marimba.ogg',key:38}],
      notes:[{layer:0,tick:1,instrument:16,detune:13},{layer:1,tick:1,instrument:1},{layer:2,tick:2,instrument:7}]}),
      'custom.nbs',{grid:8,preserveLayers:true}).project;
    p.tracks[0].delay={...sample().tracks[0].delay!,timeUnit:'seconds'};
    p.regions[0].loop=true;p.regions[0].length=2*p.patterns[0].length;
    p.tempos=[{tick:0,bpm:120},{tick:p.ppq*2,bpm:150}];
    const bytes=exportNbs(p,5,'bpm-5',layout).bytes, result=read(bytes), rows=result.layers.all;
    expect(rows.map(l=>l.name)).toEqual(['Tempo Changer','Dry - Marimba','Echo 1 - Marimba','Echo 2 - Marimba','Echo 3 - Marimba','Other','Off']);
    expect(rows.map(l=>l.notes.getTicks.length)).toEqual([2,2,2,2,2,1,0]);
    expect(rows[0].notes.getTicks).toEqual([0,24]);
    expect(rows[2].notes.all[rows[2].notes.getTicks[0]]).toMatchObject({instrument:16,pitch:13});
    expect(sound(bytes)).toEqual(sound(exportNbs(p,5,'bpm-5').bytes));
    const q=importNbs(bytes,'custom-reimport.nbs',{grid:12,preserveLayers:true}).project;
    expect(q.tempos).toEqual(p.tempos);
    expect(q.instruments.find(i=>i.name==='Marimba')).toMatchObject({rootMidi:73,sound:'marimba.ogg'});
  });

  it('keeps simultaneous mapped drum hits, then derives independent tap stacks',()=>{
    const p=sample();p.tracks[0].drumPresetId='kit';p.patterns[0].notes[0].midi=36;
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'kick',trigger:36,notes:[
      {id:'hit1',instrumentId:'basedrum',midi:60,offsetBeats:0,durationBeats:.25,velocity:1},
      {id:'hit2',instrumentId:'snare',midi:60,offsetBeats:0,durationBeats:.5,velocity:.5},
      {id:'hit3',instrumentId:'hat',midi:67,offsetBeats:.125,durationBeats:.125,velocity:.25},
    ]}]}];
    const before=structuredClone(p);
    const compact=exportNbs(p,5,'bpm-7.5'),split=exportNbs(p,5,'bpm-7.5',layout);
    const rows=read(split.bytes).layers.all;
    expect(rows).toHaveLength(8);
    expect(rows.map(l=>l.notes.getTicks)).toEqual([[0,1],[0],[1,2],[1],[2,3],[2],[3,4],[3]]);
    expect(sound(split.bytes)).toHaveLength(12);
    expect(sound(split.bytes)).toEqual(sound(compact.bytes));expect(p).toEqual(before);
  });

  it('rejects oversized multiplied track names before creating a giant output',()=>{
    const p=sample();p.tracks[0].name='长'.repeat(2048);
    p.tracks[0].delay={...p.tracks[0].delay!,interval:1/128,tail:32,feedback:1};
    expect(()=>exportNbs(p,5,'bpm-7.5',layout)).toThrow('轨道名称总长度');
  });

  it('no effect gives identical bytes, rejects non-boolean options',()=>{
    const p=sample();p.tracks[0].delay!.enabled=false;
    expect(exportNbs(p,5,'bpm-5',layout)).toEqual(exportNbs(p,5,'bpm-5'));
    for(const flag of ['true',1,null,{}]) {
      expect(()=>exportNbs(p,5,'bpm-5',{separateEchoLayers:flag} as NbsExportOptions)).toThrow('分层');
    }
  });

  it('refuses an uneditable layer explosion before writing any partial output',()=>{
    const p=sample();p.tracks[0].delay={...p.tracks[0].delay!,interval:1/128,tail:32,feedback:1};
    for(let i=1;i<3;i++) {
      const t={...newTrack('Test '+i),delay:{...p.tracks[0].delay}};p.tracks.push(t);
      p.regions.push({...p.regions[0],id:'r'+i,trackId:t.id});
    }
    const before=structuredClone(p);
    expect(()=>exportNbs(p,5,'bpm-7.5',layout)).toThrow('1 万');
    expect(p).toEqual(before);
  });
});
