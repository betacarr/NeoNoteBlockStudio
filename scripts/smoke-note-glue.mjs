import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.patterns[0].notes=[note('head',0,61,960),note('barline',3*q,64,2*q)];
p.regions[0].length=p.patterns[0].length=6*q;
p.patterns[1].notes=[note('crop-left',0,60),note('inside',q,60,720),note('crop-right',3*q,60)];
Object.assign(p.regions[1],{offset:q,start:q,length:2*q});
p.patterns[2].notes=[note('chord',720,57,480),note('partner',720,65,960)];
p.tracks[9].midiChannel=9;
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'hidden',name:'Folded',trackIds:['t21','t22'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
const notes=doc=>doc.regions.flatMap(r=>doc.patterns.find(v=>v.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset&&n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));

await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,windowSize})=>{
  const base=(await snapshot()).parsed;
  const roll=()=>page.locator('.piano-viewport canvas');
  const modal=()=>page.getByRole('dialog',{name:'音符整形'});
  const click=async(name)=>{await modal().getByRole('button',{name,exact:true}).click();await settle();};
  const apply=()=>modal().getByRole('button',{name:'应用粘合'});
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const enter=async(all=true)=>{
    await roll().focus();if(all)await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await modal().waitFor();await click('时值');await click('同音粘合');
  };
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+a');await key(mod+'+Enter');await roll().waitFor();
  assert.equal(await roll().getAttribute('data-roll-regions'),'21');
  await enter(true);
  assert.equal(await apply().isDisabled(),true);
  assert.match(await modal().innerText(),/没有首尾相接/);
  await click('音符切分');await click('应用切分');
  const divided=await snapshot();
  assert.equal(notes(divided.parsed).length,49);
  assert.equal(notes(base).length,26);
  await enter(false);
  assert.match(await modal().innerText(),/46 个音符合为 23 个 · 其余 0 个不变/);
  assert.match(await modal().innerText(),/将移除 23 次起音/);
  const splitRevision=await revision();
  await windowSize(1050,700);await settle();
  const geometry=await modal().evaluate(el=>{
    const panel=el.querySelector('.note-shape'),nav=panel.querySelector('.duration-tabs');
    return [panel.scrollWidth-panel.clientWidth,nav.scrollWidth-nav.clientWidth,
      panel.querySelector('.articulation-rows').children.length];
  });
  assert.deepEqual(geometry,[0,0,6]);
  await key('Escape');assert.equal(await revision(),splitRevision);
  assert.deepEqual(strip((await snapshot()).parsed),strip(divided.parsed));
  await enter(false);await click('应用粘合');
  const restored=await snapshot();
  assert.deepEqual(strip(restored.parsed),strip(base));
  await enter(false);assert.match(await modal().locator('.shape-nav').innerText(),/23 个音符/);
  assert.equal(await apply().isDisabled(),true);await key('Escape');
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(divided.parsed));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  console.log('PASS 24 tracks, 46 selected split notes → 23 rejoined, exact original score and IDs; cancel, compact UI and undo/redo');
  page=await reopen(restored.file);assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await verifyExports(exportFile,notes(base),[[0,.5/q],[2*q,.4/q]]);
  console.log('PASS split and glue restored NBSX, independently decoded 26 original MIDI/NBS attacks and MIDI releases');
});
