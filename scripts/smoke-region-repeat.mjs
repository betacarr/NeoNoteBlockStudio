import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
p.tempos.push({tick:4320,bpm:150});
p.timeSignatures.push({tick:3840,numerator:5,denominator:8});
p.cycle={start:0,end:3840,enabled:false};
p.markers=[{id:'a-marker',name:'Bridge',tick:3840}];
p.arrangementTrackGroups=[{id:'held',name:'Folded',trackIds:['t8','t9'],collapsed:true}];
p.tracks[3].locked=true;
p.patterns[0]={id:'p0',name:'Leader',length:960,notes:[note('a',0,60,160),note('b',360,62,200),note('c',840,64,360)]};
Object.assign(p.regions[0],{start:480,offset:360,length:1680,loop:true,chords:[{name:'C',start:0,end:960},{name:'G',start:960,end:1920}]});
p.patterns[1]={id:'p1',name:'Response',length:1920,notes:[note('d',0,72),note('e',720,70),note('f',1440,71)]};
Object.assign(p.regions[1],{start:960,length:1920});
p.regions.push({...p.regions[2],id:'occupied',start:3840,length:1200});
const expected=[
  ...[0,3840,7680].flatMap(d=>[
    ...[480,1440].map(tick=>({track:0,tick:tick+d,midi:62,duration:200})),
    ...[960,1920].map(tick=>({track:0,tick:tick+d,midi:64,duration:360})),
    ...[1080,2040].map(tick=>({track:0,tick:tick+d,midi:60,duration:160})),
    ...[72,70,71].map((midi,i)=>({track:1,tick:960+i*720+d,midi})),
  ]),
  ...p.tracks.flatMap((_,i)=>i<2 ? [] : [{track:i,tick:q,midi:54+i%24}]),
  {track:2,tick:4800,midi:56},
];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,settle,snapshot,exportFile,reopen})=>{
  const dialog=()=>page.getByRole('dialog');
  const show=async(title='多次重复片段')=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:title+'…',exact:true}).click();
    await page.getByRole('dialog',{name:title,exact:true}).waitFor();await settle();
  };
  const submit=(label='重复片段')=>dialog().getByRole('button',{name:label,exact:true});
  const apply=async(label='重复片段')=>{
    await submit(label).click();await settle();
    assert.equal(await dialog().count(),0,'dialog still open '+(await dialog().allInnerTexts()).join(' '));
    return (await snapshot()).parsed;
  };
  const choose=async(i,modifiers=[])=>{
    await page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:12,y:16}});
    await settle();
  };
  const selected=()=>page.locator('.region.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.regionId).sort());
  const rev=async()=>Number(await page.locator('.studio').getAttribute('data-revision'));
  const start=(await snapshot()).parsed,rev0=await rev();
  await choose(2);await show();
  assert.match(await dialog().innerText(),/目标位置已有片段/);assert.ok(await submit().isDisabled());
  await key('Escape');assert.equal(await rev(),rev0);
  await choose(0);await choose(1,[mod]);await show();
  const count=()=>dialog().getByRole('spinbutton',{name:'新增份数'});
  for(const invalid of ['0','1.5','129','']) {
    await count().fill(invalid);await settle();assert.ok(await submit().isDisabled());
  }
  await count().fill('2');await settle();
  assert.match(await dialog().innerText(),/间隔 2400 tick/);
  const selectLinked=async()=>{
    await dialog().getByRole('combobox',{name:'重复间距'}).selectOption('cycle');
    await dialog().getByRole('combobox',{name:'副本类型'}).selectOption('linked');await settle();
    assert.match(await dialog().innerText(),/间隔 3840 tick/);
    assert.match(await dialog().innerText(),/18 次起音/);
  };
  await selectLinked();
  if(process.env.NEONBS_REPEAT_QA)await dialog().screenshot({path:process.env.NEONBS_REPEAT_QA});
  await key('Escape');assert.equal(await rev(),rev0);
  assert.deepEqual(strip((await snapshot()).parsed),strip(start));assert.deepEqual(await selected(),['r0','r1']);
  console.log('PASS occupied destination and invalid copy counts blocked; cycle preview and cancellation preserve selection and history');
  await show();const independent=await apply();
  assert.equal(await rev(),rev0+1);
  assert.equal(independent.patterns.length,28);assert.equal(independent.regions.length,29);
  assert.deepEqual(independent.regions.slice(-4).map(r=>r.start),[2880,3360,5280,5760]);
  assert.equal(new Set(independent.regions.slice(-4).map(r=>r.patternId)).size,4);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(start));assert.deepEqual(await selected(),['r0','r1']);
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(independent));
  await menu('undo');assert.deepEqual(await selected(),['r0','r1']);
  console.log('PASS 24-track default independent ×2: original offsets, stagger, internal loop, full one-step undo and redo');
  await show();await selectLinked();const linked=await apply();
  assert.deepEqual(linked.patterns,start.patterns);
  assert.deepEqual(linked.regions.slice(0,25),start.regions);
  assert.deepEqual(linked.regions.slice(-4).map(r=>[r.start,r.patternId]),[[4320,'p0'],[4800,'p1'],[8160,'p0'],[8640,'p1']]);
  const last=linked.regions.slice(-2).map(r=>r.id).sort();assert.deepEqual(await selected(),last);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(start));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(linked));assert.deepEqual(await selected(),last);
  const beforeMidi=await exportFile('mid');
  await show('原位解除共享');const final=await apply('原位解除共享');
  assert.equal(final.patterns.length,26);
  assert.deepEqual(final.regions.slice(0,-2),linked.regions.slice(0,-2));
  assert.deepEqual(final.patterns.slice(0,24),start.patterns);
  for(const [i,r] of final.regions.slice(-2).entries()) {
    assert.notEqual(r.patternId,'p'+i);assert.equal(r.id,linked.regions[27+i].id);
    assert.equal(r.offset,linked.regions[27+i].offset);
  }
  for(const k of ['tempos','timeSignatures','cycle','markers','tracks','arrangementTrackGroups'])assert.deepEqual(final[k],start[k]);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(linked));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(final));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(final));
  assert.deepEqual((await exportFile('mid')).wireTracks,beforeMidi.wireTracks);
  await verifyExports(exportFile,expected,[[0,.5/q],[4320,.4/q]],[[0,4,4],[3840,5,8]]);
  console.log('PASS two linked repeats preserve silence across 4/4 → 5/8. Only last pair detached; exact SMF event order, NBSX reopen and export readback');
});
