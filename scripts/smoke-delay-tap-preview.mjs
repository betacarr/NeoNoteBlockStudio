import assert from 'node:assert/strict';
import { fromArrayBuffer } from '@nbsjs/core';
import { desktop, makeProject, mod, note } from './core-edit-harness.mjs';

const p=makeProject(24);
p.name='Per-tap Delay inspector';
p.tracks[0].pan=.5;
p.tracks[0].delay={enabled:true,mode:'tail',timeUnit:'beats',interval:.125,feedback:.75,wet:1,panMode:'center-right',
  panAmount:.5,attack:0,decay:.25,sustain:.7,release:.5,releaseOffset:0,tail:1.125};
p.patterns[0].notes=[{...note('first',0,66,120),pan:.25}];
const clean=({modifiedAt,...rest})=>rest;
const read=bytes=>fromArrayBuffer(Uint8Array.from(bytes).buffer);

await desktop(p,async({snapshot,menu,settle,key,button,windowSize,reopen,page,exportFile,readLastExport})=>{
  const figure=()=>page.getByRole('figure',{name:'逐次回声'}), strip=()=>figure().getByRole('slider');
  const open=async()=>{
    const panel=page.locator('details.effect-fold').first();
    if(!await panel.evaluate(el=>el.open))await panel.locator('summary').click();
    await settle();
    await figure().scrollIntoViewIfNeeded();
  };
  const taps=()=>figure().locator('[data-wet-tap]').evaluateAll(els=>els.map(e=>['wetTap','elapsed','gain','pan'].map(k=>+e.dataset[k])));
  const bounds=async()=>{
    const overflow=await figure().evaluate(el=>[el,...el.querySelectorAll('*')].filter(v=>v.clientWidth&&v.scrollWidth>v.clientWidth+1).map(v=>[v.className,v.scrollWidth,v.clientWidth]));
    assert.deepEqual(overflow,[]);
  };
  await windowSize(1100,740);
  const base=await snapshot();
  await open();await bounds();
  assert.match(await figure().innerText(),/示例原音/);
  const expected=Array.from({length:9},(_,i)=>[i+1,(i+1)*.125,.75**(i+1),i===0?0:i%2?.5:-.5]);
  assert.deepEqual(await taps(),expected.slice(0,5));
  assert.equal(await strip().getAttribute('aria-valuemax'),'9');
  await figure().locator('[data-wet-tap="3"]').click();await settle();
  assert.equal(await strip().getAttribute('aria-valuenow'),'3');
  await key('End');assert.equal(await strip().getAttribute('aria-valuenow'),'9');
  assert.deepEqual(await taps(),expected.slice(5));
  await key('ArrowLeft');assert.equal(await strip().getAttribute('aria-valuenow'),'8');
  await button('上一页回声').click();await settle();assert.equal(await strip().getAttribute('aria-valuenow'),'1');
  await button('下一页回声').click();await settle();assert.equal(await strip().getAttribute('aria-valuenow'),'6');
  await strip().press('Home');await settle();
  assert.deepEqual(clean((await snapshot()).parsed),clean(base.parsed));
  console.log('PASS pointer + page / Home / End / arrow inspect all nine echoes, no project or MIDI edits');
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:12,y:14}});
  await key(mod+'+Enter');
  await page.locator('.piano-viewport canvas').focus();
  await key(mod+'+a');await open();await bounds();
  const heading=await figure().locator('figcaption').innerText();
  assert.match(heading,/选中原音/);assert.match(heading,/0.125 拍/);assert.match(heading,/右 75%/);
  assert.deepEqual(await taps(),expected.slice(0,5));
  if(process.env.NEONBS_QA_TAP_IMAGE)await figure().screenshot({path:process.env.NEONBS_QA_TAP_IMAGE});
  const pan=page.getByLabel('Delay 回声声像');
  await pan.selectOption('relative');await settle();
  assert.deepEqual((await taps()).map(row=>row[3]),[.25,1,.25,1,.25]);
  await strip().press('End'); await settle();
  await menu('undo');assert.deepEqual(clean((await snapshot()).parsed),clean(base.parsed));
  await menu('redo');assert.equal((await snapshot()).parsed.tracks[0].delay.panMode,'relative');
  await menu('undo');const saved=await snapshot();
  page=await reopen(saved.file);await windowSize(1440,900);await open();await bounds();
  assert.deepEqual(await taps(),expected.slice(0,5));
  await exportFile('nbs','bpm-7.5',[175,...Array(32).fill(100)],true);
  const split=read(await readLastExport());
  for(const [i,tick,gain,panValue] of expected) {
    const l=split.layers.all[i],n=l.notes.all[tick*8];
    assert.equal(l.stereo?(n.panning+l.stereo)/2:n.panning,panValue*100);
    assert.equal(n.velocity*l.volume/100,Math.round(gain*80));
  }
  console.log('PASS inspector uses actual selected note R75 / 0.125 beats, wet C/R/L; relative toggles one undo, saved NBSX and 9 NBS taps agree');
});

const many=makeProject(24);
many.tracks[0].delay={...p.tracks[0].delay,panMode:'left-right',feedback:1,interval:1/128,tail:32};
await desktop(many, async({page,key,windowSize,snapshot,settle})=>{
  await windowSize(1060,720);
  const before=await snapshot();
  await page.locator('details.effect-fold summary').first().click();await settle();
  const view=page.getByRole('figure',{name:'逐次回声'});
  const slider=view.getByRole('slider');
  await slider.press('End');await settle();
  assert.equal(await slider.getAttribute('aria-valuenow'),'4096');
  assert.equal(await view.locator('[data-wet-tap]').count(),1);
  assert.match(await slider.getAttribute('aria-valuetext'),/32 拍.*100%.*右 50%/);
  await key('PageUp');assert.equal(await slider.getAttribute('aria-valuenow'),'4091');
  await key('Home');assert.equal(await slider.getAttribute('aria-valuenow'),'1');
  assert.equal(await view.locator('[data-wet-tap]').count(),5);
  assert.equal(await view.evaluate(el=>[el,...el.querySelectorAll('*')].every(v=>!v.clientWidth||v.scrollWidth<=v.clientWidth+1)),true);
  assert.deepEqual(clean((await snapshot()).parsed),clean(before.parsed));
  console.log('PASS 4096 taps at 1/128 beats, only five DOM bars, no horizontal overflow at 1060 x 720 or edits');
});
