import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.patterns[0].notes=[note('first',0,61),note('second',q/2,61,360)];
p.patterns[1].notes=[note('crop-left',0,60),note('middle',q,60,480),note('crop-right',3*q,60)];
Object.assign(p.regions[1],{offset:q,start:q,length:2*q});
p.patterns[2].notes[0].duration=720;
p.tracks[9].midiChannel=9;
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'hidden',name:'Folded',trackIds:['t21','t22'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
const notes=doc=>doc.regions.flatMap(r=>doc.patterns.find(v=>v.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset&&n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));

await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,windowSize})=>{
  const base=(await snapshot()).parsed;
  const expected=structuredClone(base);
  for (const [i,pt] of expected.patterns.entries()) if(i<21 && i!==9 && i!==1)
    for (const n of pt.notes) n.duration=q/2;
  const roll=()=>page.locator('.piano-viewport canvas');
  const modal=()=>page.getByRole('dialog',{name:'音符整形'});
  const click=async(name)=>{await modal().getByRole('button',{name,exact:true}).click();await settle();};
  const choose=async(value)=>{await modal().getByLabel('收音方式').selectOption(value);await settle();};
  const apply=()=>modal().getByRole('button',{name:'应用时值'});
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const enter=async()=>{
    await roll().focus();await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await modal().waitFor();await click('时值');
  };
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+a');await key(mod+'+Enter');await roll().waitFor();
  assert.equal(await roll().getAttribute('data-roll-regions'),'21');
  const start=await revision();
  await menu('stop');await enter();
  assert.match(await modal().innerText(),/延长 19 · 缩短 1 · 不变 1 · 保留打击乐 1/);
  assert.equal(await modal().locator('.release-rows > div').count(),6);
  await click('1/4');assert.match(await modal().getByRole('alert').innerText(),/同音重叠/);
  assert.equal(await apply().isDisabled(),true);
  await choose('scale');await click('100%');assert.equal(await apply().isDisabled(),true);
  await click('75%');assert.equal(await apply().isEnabled(),true);
  await choose('playhead');assert.match(await modal().getByRole('alert').innerText(),/播放头/);
  assert.equal(await apply().isDisabled(),true);
  await choose('latest');assert.match(await modal().getByRole('alert').innerText(),/同音重叠/);
  await key('Escape');assert.equal(await revision(),start);
  assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  console.log('PASS preview does not mutate; overlap, zero target, 100%, 75%, latest and playhead checks');
  await enter();
  for(const [width,height] of [[1366,768],[1050,700]]){
    await windowSize(width,height);await settle();
    const layout=await modal().evaluate(el=>{
      const panel=el.querySelector('.note-shape'),nav=el.querySelector('.shape-nav');
      const r=nav.getBoundingClientRect(),buttons=[...nav.querySelectorAll('button')].map(e=>e.getBoundingClientRect());
      return [panel.scrollWidth-panel.clientWidth,buttons.some(c=>c.left<r.left-1||c.right>r.right+1),
        buttons.length,new Set(buttons.map(b=>Math.round(b.top))).size];
    });
    assert.deepEqual(layout,[0,false,6,1]);
  }
  await click('应用时值');assert.equal(await modal().count(),0);
  const out=await snapshot();assert.deepEqual(strip(out.parsed),strip(expected));
  await key(mod+'+z');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(expected));
  console.log('PASS six compact modes, exactly 20 duration changes, crop/GM10/locked/folded untouched; one undo/redo');
  page=await reopen(out.file);
  assert.deepEqual(strip((await snapshot()).parsed),strip(expected));
  await verifyExports(exportFile,notes(expected),[[0,.5/q],[2*q,.4/q]]);
  console.log('PASS fresh NBSX, MIDI attack/release and NBS 25 attacks preserved across 120→150 BPM');
  await page.locator('[data-testid=region][data-region-id=r2]').click({position:{x:14,y:15}});
  await key(mod+'+Enter');await roll().waitFor();await menu('stop');await menu('next-bar');await enter();
  await choose('playhead');assert.match(await modal().innerText(),/480 → 2880/);
  await click('应用时值');expected.patterns[2].notes[0].duration=2880;
  assert.deepEqual(strip((await snapshot()).parsed),strip(expected));
  console.log('PASS single-region release exactly at playhead 2.1.0 after cross-region edit');
});
