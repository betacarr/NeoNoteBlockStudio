import assert from 'node:assert/strict';
import {desktop,makeProject,mod} from './core-edit-harness.mjs';

const p=makeProject(24), q=p.ppq;
p.regions.push({...p.regions[0],id:'r24',start:q*4});
p.tracks[3].locked=true;
p.arrangementTrackGroups=[{id:'g',name:'Folder',trackIds:['t8','t9'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
const state=doc=>doc.regions.filter(r=>r.muted).map(r=>r.id);
const mute='静音所选片段',unmute='取消所选片段静音';
await desktop(p,async({page,menu,settle,snapshot,exportFile,reopen})=>{
  const clip=id=>page.locator('[data-testid=region][data-region-id=r'+id+']');
  const pick=async(id,modifiers=[])=>{
    await clip(id).click({position:{x:14,y:17},modifiers});await settle();
  };
  const visual=()=>page.locator('.region[data-muted=true]').evaluateAll(nodes=>nodes.map(n=>n.dataset.regionId).sort());
  const selected=()=>page.locator('.region.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.regionId).sort());
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  const viaMenu=async name=>{await item('编辑').click();await item(name).click();await settle();};
  const viaContext=async(id,name)=>{
    await clip(id).click({button:'right',position:{x:16,y:18}});
    await item(name).click();await settle();
  };
  const start=(await snapshot()).parsed;
  const wireBefore=await exportFile('mid');
  await pick(1);await viaContext(0,mute); // right-click replaces an unselected target
  assert.deepEqual(await visual(),['r0']);assert.deepEqual(await selected(),['r0']);
  assert.match(await clip(0).innerText(),/静音/);
  const first=(await snapshot()).parsed;
  assert.deepEqual(state(first),['r0']);assert.deepEqual(first.patterns,start.patterns);
  await pick(1,[mod]);assert.deepEqual(await selected(),['r0','r1']);
  await viaContext(1,mute); // mixed context selection becomes muted, no collapse
  assert.deepEqual(await visual(),['r0','r1']);
  assert.deepEqual(await selected(),['r0','r1']);
  const together=(await snapshot()).parsed;
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(together));
  await viaMenu(unmute);assert.deepEqual(strip((await snapshot()).parsed),strip(start));
  await menu('undo');const saved=await snapshot();
  assert.deepEqual(strip(saved.parsed),strip(together));
  console.log('PASS 24 tracks: right-click retarget, mixed selection, undo/redo, edit menu, restore prior mix');
  page=await reopen(saved.file);
  assert.deepEqual(await visual(),['r0','r1']);
  assert.deepEqual(strip((await snapshot()).parsed),strip(together));
  const confirm=async reports=>assert.match(reports.join(' '),/静音片段/);
  const midi=await exportFile('mid',undefined,undefined,undefined,confirm);
  assert.deepEqual(midi,wireBefore);assert.equal(midi.notes.filter(n=>n.on).length,25);
  const nbs=await exportFile('nbs','bpm-7.5',undefined,undefined,confirm);
  assert.equal(nbs.notes.length,23);
  assert.deepEqual(nbs.notes.filter(n=>n.midi===54).map(n=>n.tick),[40]);
  assert.ok(!nbs.notes.some(n=>n.midi===55));
  console.log('PASS fresh reopen: original 25 MIDI notes unchanged, 23 NBS only, linked sibling at column 40');
});
