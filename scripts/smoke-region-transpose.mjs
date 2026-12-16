import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.markers=[{id:'keep-marker',name:'Bridge',tick:q}];
p.tracks[9].midiChannel=9;
p.patterns[0].length=5*q;
p.regions[0].offset=120;
p.patterns[0].notes=[
  note('cropped-before',0,31),note('low',120,53),note('middle',q+120,65,300),
  note('upper',3*q+120,76),note('cropped-after',4*q+120,97),
];
p.patterns[0].midiEvents=[
  {id:'cc0',tick:q+120,order:2,event:{type:'controller',deltaTime:0,channel:0,controllerType:11,value:72}},
  {id:'pc0',tick:3*q+120,order:3,event:{type:'programChange',deltaTime:0,channel:0,programNumber:12}},
];
const expected=[
  {track:0,tick:0,midi:54},{track:0,tick:q,midi:66,duration:300},{track:0,tick:3*q,midi:77},
  ...Array.from({length:23},(_,i)=>({track:i+1,tick:q,midi:i===8?63:56+i})),
];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,snapshot,exportFile,reopen,settle})=>{
  const dialog=()=>page.getByRole('dialog',{name:'片段统一移调'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const set=async shift=>{await dialog().getByLabel('移动半音').fill(String(shift));await settle();};
  const open=async()=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'片段统一移调…',exact:true}).click();
    await dialog().waitFor();await settle();
  };
  const before=await exportFile('mid'), first=(await snapshot()).parsed;
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:16}});
  await key(mod+'+a');await open();
  assert.match(await dialog().innerText(),/23 轨 · 23 个片段 · 25 个旋律音符/);
  assert.match(await dialog().innerText(),/仅 \+1 半音/);
  assert.ok(await button('应用移调').isDisabled());
  await button('再移动 +12 半音').click();await settle();
  assert.ok(await button('应用移调').isDisabled());
  await dialog().getByRole('checkbox').check();assert.ok(await button('应用移调').isEnabled());
  await set(5);assert.ok(await button('应用移调').isDisabled());
  await set(38);assert.match(await dialog().getByRole('alert').innerText(),/NBS/);
  await set(-64);assert.match(await dialog().getByRole('alert').innerText(),/MIDI 0/);
  await set(1.5);assert.match(await dialog().getByRole('alert').innerText(),/整数/);
  await key('Escape');assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  console.log('PASS no-op and invalid ranges blocked, warning consent resets on value change, Escape does not change score');
  await open();
  await button('预览最近可用值 +1').click();await settle();
  assert.match(await dialog().innerText(),/1 → 0 个/);
  await dialog().locator('summary').click();await settle();
  assert.equal(await dialog().locator('li').count(),23);
  assert.ok(await dialog().evaluate(e=>[e,...e.querySelectorAll('button,label,section,.modal-body')].every(el=>el.scrollWidth<=el.clientWidth+1)));
  if(process.env.NEONBS_TRANSPOSE_QA) await dialog().screenshot({path:process.env.NEONBS_TRANSPOSE_QA});
  await button('应用移调').click();await dialog().waitFor({state:'hidden'});await settle();
  const actual=(await snapshot()).parsed;
  const target=structuredClone(first);
  for(const [i,pattern] of target.patterns.entries()) {
    if (i!==9) for (const n of pattern.notes) if (!n.id.startsWith('cropped')) n.midi++;
  }
  assert.deepEqual(strip(actual),strip(target));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(target));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  console.log('PASS 24 tracks, 25 changed notes, both outside-crop events and explicit channel 10 preserved, undo/redo and NBSX reopen');
  const {midi}=await verifyExports(exportFile,expected,[[0,.5/q],[2*q,.4/q]]);
  const wire=structuredClone(before.wireTracks);
  for(const track of wire) for(const e of track) if((e.type==='noteOn'||e.type==='noteOff') && e.channel!==9) e.noteNumber++;
  assert.deepEqual(midi.wireTracks,wire);
  console.log('PASS full SMF track order and channel messages including CC11 and Program Change; only intended note keys differ');
});
