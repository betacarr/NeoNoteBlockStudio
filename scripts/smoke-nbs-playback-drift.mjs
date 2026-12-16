import assert from 'node:assert/strict';
import { fromArrayBuffer } from '@nbsjs/core';
import { desktop, makeProject, note } from './core-edit-harness.mjs';

const p=makeProject(24),q=p.ppq;
p.name='1000 beats / grid versus elapsed playback';
p.tempos=[{tick:0,bpm:137}];
p.patterns[0].length=p.regions[0].length=1001*q;
p.patterns[0].notes=[note('downbeat',0,66),note('last',1000*q,60)];
const clean=({modifiedAt,...rest})=>rest;
const read=bytes=>fromArrayBuffer(Uint8Array.from(bytes).buffer);

await desktop(p,async({snapshot,windowSize,reopen,exportFile,readLastExport})=>{
  const base=await snapshot();
  await windowSize(1100,740);
  let report;
  const inspect=reports=>{report=reports.join(' ');};
  await exportFile('nbs','bpm-7.5',undefined,undefined,inspect);
  const a=read(await readLastExport());
  assert.deepEqual(a.layers.all[0].notes.getTicks,[0,8000]);
  assert.equal(a.getTempo(),18.27);
  const err=8000/a.getTempo()-60000/137;
  assert.equal((err*1000).toFixed(2),'-79.90');
  assert.match(report,/最大起音偏差 79\.90 ms（格号 8000，比原谱早）/);
  assert.doesNotMatch(report,/个音符未落在/);
  console.log('PASS all 24 voices on grid, header 18.27 TPS: independent wire check 79.90 ms early at grid 8000');
  await exportFile('nbs','bpm-5',undefined,undefined,inspect);
  const b=read(await readLastExport());
  assert.deepEqual(b.layers.all[0].notes.getTicks,[0,12000]);
  assert.equal(b.getTempo(),27.4);assert.ok(Math.abs(12000/b.getTempo()-60000/137)<1e-9);
  assert.doesNotMatch(report,/最大起音偏差/);
  const saved=await snapshot();
  assert.deepEqual(clean(saved.parsed),clean(base.parsed));
  await reopen(saved.file);
  assert.deepEqual(clean((await snapshot()).parsed),clean(base.parsed));
  const midi=await exportFile('mid');
  assert.equal(midi.notes.filter(n=>n.on).length,25);
  console.log('PASS 12 columns/beat: 27.4 TPS, no false warning. Project save/reopen unchanged, 25 original MIDI starts');
});
