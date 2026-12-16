import assert from 'node:assert/strict';
import { fromArrayBuffer } from '@nbsjs/core';
import { desktop, makeProject, note } from './core-edit-harness.mjs';

const p=makeProject(24);
p.name='Wet pan versus dry';
p.tracks[0].pan=.5;
p.tracks[0].delay={enabled:true,mode:'tail',timeUnit:'beats',interval:.125,feedback:.5,wet:1,
  panAmount:.5,attack:0,decay:.25,sustain:.7,release:.5,releaseOffset:0,tail:.375};
p.patterns[0].notes=[{...note('first',0,66,120),pan:.25}];
const clean=({modifiedAt,...rest})=>rest;
const read=bytes=>fromArrayBuffer(Uint8Array.from(bytes).buffer);
const rest=Array(23).fill(100);

await desktop(p,async({snapshot,menu,settle,windowSize,reopen,page,exportFile,readLastExport})=>{
  const open=async()=>{
    const panel=page.locator('details.effect-fold').first();
    if(!await panel.evaluate(el=>el.open))await panel.locator('summary').click();
    await settle();
    return panel.getByLabel('Delay 回声声像');
  };
  await windowSize(1100,740);
  const base=await snapshot();
  const control=await open();
  assert.equal(await control.inputValue(),'relative');
  assert.equal(await control.evaluate(el=>{
    const panel=el.closest('.effect-fold'), ctx=document.createElement('canvas').getContext('2d');
    const style=getComputedStyle(el);ctx.font=style.font;
    const text=Math.max(...[...el.options].map(o=>ctx.measureText(o.text).width));
    return el.offsetWidth>85 && el.clientWidth>=text+parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)+20
      && panel.scrollWidth<=panel.clientWidth+1;
  }),true);
  await exportFile('nbs','bpm-7.5',[175,125,200,125,...rest],false);
  await control.selectOption('center-right');await settle();
  const saved=await snapshot();
  const expected=structuredClone(base.parsed);
  expected.tracks[0].delay.panMode='center-right';
  assert.deepEqual(clean(saved.parsed),clean(expected));
  await menu('undo');
  assert.deepEqual(clean((await snapshot()).parsed),clean(base.parsed));
  await menu('redo');
  assert.deepEqual(clean((await snapshot()).parsed),clean(expected));
  page=await reopen(saved.file);
  assert.equal(await (await open()).inputValue(),'center-right');
  assert.deepEqual(clean((await snapshot()).parsed),clean(expected));
  console.log('PASS 24 tracks: relative by default, one change, undo/redo, save and reopen preserve dry pan and independent tap order');
  const midi=await exportFile('mid');
  assert.equal(midi.notes.filter(n=>n.on).length,24);
  await exportFile('nbs','bpm-7.5',[175,100,150,50,...rest],false);
  const compact=read(await readLastExport());
  await exportFile('nbs','bpm-7.5',[175,100,100,100,...rest],true);
  const split=read(await readLastExport());
  assert.deepEqual(split.layers.all.slice(0,4).map(l=>[l.volume,l.stereo]),[[100,0],[40,0],[20,100],[10,-100]]);
  for(const file of [compact,split]){
    const events=file.layers.all.flatMap(l=>l.notes.getTicks.map(t=>{
      const n=l.notes.all[t];
      return [t,n.velocity*l.volume/100,l.stereo?(n.panning+l.stereo)/2:n.panning];
    })).filter(([t])=>t<8);
    assert.deepEqual(events,[[0,80,75],[1,40,0],[2,20,50],[3,10,-50]]);
  }
  console.log('PASS 24 MIDI onsets, 27 NBS notes. Compact = split: dry R75, then C/R50/L50 at gains 80/40/20/10');
});
