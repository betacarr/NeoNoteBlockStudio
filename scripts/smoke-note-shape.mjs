import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, seconds } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.tracks[23].locked=true;
p.regions[0].length=2*q;
p.patterns[0].notes=[note('a',0,60,1440),note('b',q,60,1440),note('c',q,66)];
p.regions.push({...p.regions[0],id:'r24',patternId:'p24',start:2*q,offset:120});
p.patterns.push({...p.patterns[0],id:'p24',notes:[
  note('d',120,60,1200), {...note('e',q+120,60),velocity:.6},note('outside',0,72),
]});
p.patterns[1].notes=[{...note('f',0,60),velocity:.4},{...note('g',1.5*q,60),velocity:.55},{...note('h',3*q,60),velocity:.9}];
const sort=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
const strip=({modifiedAt,...rest})=>rest;
const near=(a,b,eps=1e-8)=>assert.ok(Math.abs(a-b)<eps,a+' not close to '+b);
const expected=[
  [0,0,60,952,.65],[0,q,60,952,.75],[0,q,66,240,.75],[0,2*q,60,952,.85],[0,3*q,60,240,.7],
  [1,0,60,240,.25],[1,1.5*q,60,240,.55],[1,3*q,60,240,1],
  ...Array.from({length:22},(_,i)=>[i+2,q,56+i,240,i===21?.8:.75]),
];
const attacks=tick=>Math.min(2,tick/q)*.5+Math.max(0,tick/q-2)*.4;
await desktop(p,async({page,key,menu,snapshot,reopen,settle,exportFile})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符整形'});
  const click=async name=>{await dialog().getByRole('button',{name,exact:true}).click();await settle();};
  const open=async()=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await dialog().waitFor();await settle();
  };
  const roll=()=>page.locator('.piano-viewport canvas');
  const all=async()=>{await roll().focus();await key(mod+'+a');};
  const image=async id=>{if(process.env.NEONBS_SHAPE_QA) await dialog().screenshot({path:process.env.NEONBS_SHAPE_QA+'-'+id+'.png'});};
  const first=(await snapshot()).parsed;
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:16}});
  await key(mod+'+a');await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  await all();await open();
  assert.match(await dialog().innerText(),/24 个片段 · 29 个音符/);
  await click('交换首尾力度');await key('Escape');
  assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  await all();await open();
  await dialog().getByLabel('起点增减百分点').fill('-15');
  await dialog().getByLabel('终点增减百分点').fill('15');await settle();
  assert.match(await dialog().innerText(),/1 个起音位置触及力度边界/);
  assert.match(await dialog().innerText(),/将调整 28 个音符/);
  await image('ramp');await click('应用渐变');await dialog().waitFor({state:'hidden'});
  const shaped=(await snapshot()).parsed;
  assert.deepEqual(shaped.regions,p.regions);assert.deepEqual(shaped.tracks,p.tracks);
  assert.deepEqual(shaped.patterns[23],p.patterns[23]);
  assert.deepEqual(shaped.patterns[24].notes[2],p.patterns[24].notes[2]);
  const merged=shaped.regions.flatMap((r,i)=>shaped.patterns[i].notes.filter(n=>n.tick>=r.offset && n.tick<r.offset+r.length)
    .map(n=>[Number(r.trackId.slice(1)),r.start+n.tick-r.offset,n.midi,Math.round(n.velocity*100)]));
  assert.deepEqual(sort(merged),sort(expected.map(([track,tick,midi,,vel])=>[track,tick,midi,Math.round(vel*100)])));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(shaped));
  console.log('PASS 24 tracks, 25 regions: one absolute ramp, 28 changed, clamped harmony, locked track and crop untouched; undo/redo');
  await all();await open();await click('修剪同音重叠');
  await dialog().getByLabel('间隔 tick').fill('0');
  assert.ok(await dialog().getByRole('button',{name:'应用修剪'}).isDisabled());
  await dialog().getByLabel('间隔 tick').fill('8');await settle();
  assert.match(await dialog().innerText(),/将调整 3 个音符/);
  assert.match(await dialog().innerText(),/1 个原本越过片段末端/);
  await image('trim');await click('应用修剪');await dialog().waitFor({state:'hidden'});
  const after=(await snapshot()).parsed;
  const wanted=structuredClone(shaped);
  wanted.patterns[0].notes[0].duration=wanted.patterns[0].notes[1].duration=wanted.patterns[24].notes[0].duration=952;
  assert.deepEqual(strip(after),strip(wanted));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(shaped));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(after));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(after));
  console.log('PASS trim across clip seam, 3 repeated tails only, invalid gap blocked, undo/redo and fresh NBSX reopen');
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  assert.deepEqual(sort(midi.notes.map(n=>[n.name,n.tick,n.midi,n.on,n.velocity])),
    sort(expected.flatMap(([track,tick,midi,duration,vel])=>[
      ['Voice '+track,tick,midi,true,Math.round(vel*127)],['Voice '+track,tick+duration,midi,false,0],
    ])));
  assert.deepEqual(sort(nbs.notes.map(n=>[n.tick,n.midi,n.velocity,n.instrument])),
    sort(expected.map(([,tick,midi,,vel])=>[tick/120,midi,Math.round(vel*100),0])));
  for(const [,tick] of expected){
    near(seconds(tick,midi.tempos),attacks(tick),.00001);
    near(seconds(tick/120,nbs.tempos,1/nbs.rate),attacks(tick),.00001);
  }
  console.log('PASS independent MIDI on/off and NBS v5 velocities and absolute times; '+expected.length+' attacks at 120/150 BPM');
});
