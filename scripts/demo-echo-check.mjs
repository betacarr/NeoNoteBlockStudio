import assert from 'node:assert/strict';
import { fromArrayBuffer } from '@nbsjs/core';
import { desktop, makeProject, note } from './core-edit-harness.mjs';
import { writeFile, readFile } from 'node:fs/promises';

const p=makeProject(1);
p.name='Echo Study - 8 cells per beat';
Object.assign(p.instruments[0],{id:'pling',name:'Pling',englishName:'Pling',nbsIndex:15,gmProgram:4,sound:'minecraft:block.note_block.pling'});
Object.assign(p.tracks[0],{name:'Pling',instrumentId:'pling',delay:{enabled:true,mode:'tail',timeUnit:'beats',
  interval:.5,feedback:.65,wet:1,panAmount:.5,attack:0,decay:.25,sustain:.7,release:.5,releaseOffset:0,tail:1.5}});
const melody=[[0,66],[1,69],[2,73],[4,76],[5,73],[6,71],[8,68],[9,71],[10,74],[12,73],[13,71],[14,69],[16,66]];
p.patterns[0].notes=melody.map(([beat,m],i)=>({...note('n'+i,beat*960,m,240),velocity:1}));
p.patterns[0].length=p.regions[0].length=20*960;
await desktop(p,async({snapshot,exportFile,readLastExport})=>{
  const first=await snapshot();
  await exportFile('nbs','bpm-7.5',undefined,true);
  const bytes=await readLastExport(),song=fromArrayBuffer(Uint8Array.from(bytes).buffer);
  assert.deepEqual(song.layers.all.map(l=>[l.volume,l.stereo,l.notes.getTicks.length]),
    [[100,0,13],[65,-100,13],[42,100,13],[27,-100,13]]);
  for (const [i,l] of song.layers.all.entries()){
    assert.deepEqual(l.notes.getTicks,melody.map(([beat])=>beat*8+i*4));
    for(const [beat,m] of melody){
      const n=l.notes.all[beat*8+i*4];assert.equal(n.key,m-21);assert.equal(n.velocity,100);assert.equal(n.instrument,15);assert.equal(n.panning,0);
    }
  }
  await writeFile('.qa/NeoNBS-Pling-Delay-8.nbs',bytes,{flag:'wx'});
  await writeFile('.qa/NeoNBS-Pling-Delay-source.nbsx',await readFile(first.file),{flag:'wx'});
  console.log('PASS live export: 13 dry Pling notes, 39 individual echoes; 250,500,750 ms; gains 100/65/42/27%, effective pan center,left 50%,right 50%,left 50%');
});
