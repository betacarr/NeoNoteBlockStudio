import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
p.tempos.push({tick:1440,bpm:150});
p.cycle={start:120,end:3480,enabled:false};
p.arrangementTrackGroups=[{id:'held',name:'Folded',trackIds:['t8','t9'],collapsed:true}];
p.patterns[0]={id:'p0',name:'Phrase',length:960,notes:[note('a',0,60,720),note('b',360,65,800),note('c',840,68,480)]};
Object.assign(p.regions[0],{offset:360,length:2520,loop:true,chords:[{name:'C',start:360,end:1500},{name:'G',start:1500,end:2880}]});
for(const i of [1,3,8])Object.assign(p.regions[i],{patternId:'p0',length:960});
p.tracks[3].locked=true;
p.patterns.push({id:'p24',name:'Overlap',length:720,notes:[note('extra',240,50,119)]});
p.regions.push({id:'r24',trackId:'t0',patternId:'p24',start:1200,offset:0,length:600,loop:false});
const expected=[
  ...[0,960,1920].map(tick=>({track:0,tick,midi:65,duration:800})),
  ...[480,1440,2400].map(tick=>({track:0,tick,midi:68,duration:480})),
  ...[600,1560].map(tick=>({track:0,tick,midi:60,duration:720})),
  {track:0,tick:1440,midi:50,duration:119},
  ...[1,3,8].flatMap(track=>[{track,tick:0,midi:60,duration:720},{track,tick:360,midi:65,duration:800},{track,tick:840,midi:68,duration:480}]),
  ...p.tracks.flatMap((_,i)=>[0,1,3,8].includes(i) ? [] : [{track:i,tick:q,midi:54+i%24}]),
];
const strip=({modifiedAt,...rest})=>rest;
const source=(doc,id='r0')=>doc.patterns.find(pt=>pt.id===doc.regions.find(r=>r.id===id).patternId);
await desktop(p,async({page,key,menu,settle,snapshot,exportFile,reopen})=>{
  const unlink='原位解除共享',expand='展开片段循环';
  const dialog=()=>page.getByRole('dialog');
  const show=async title=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:title+'…',exact:true}).click();
    await page.getByRole('dialog',{name:title,exact:true}).waitFor();await settle();
  };
  const run=async name=>{
    await dialog().getByRole('button',{name,exact:true}).click();await settle();
    assert.equal(await dialog().count(),0,'dialog still open: '+(await dialog().allInnerTexts()).join(' '));
  };
  const location=()=>page.locator('[data-testid=region][data-region-id=r0]');
  const start=(await snapshot()).parsed;
  const rev=async()=>Number(await page.locator('.studio').getAttribute('data-revision'));
  const rev0=await rev();
  await location().click({position:{x:12,y:14}});
  await show(unlink);assert.match(await dialog().innerText(),/其余关联副本保持原样（3 个）/);
  await key('Escape');assert.equal(await rev(),rev0);
  await show(unlink);await run(unlink);
  const separate=(await snapshot()).parsed;
  assert.equal(await rev(),rev0+1);
  assert.equal(separate.patterns.length,start.patterns.length+1);
  assert.notEqual(source(separate).id,'p0');
  assert.equal(separate.regions[0].loop,true);
  assert.deepEqual(separate.regions.slice(1),start.regions.slice(1));
  assert.deepEqual(separate.patterns.slice(0,25),start.patterns);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(start));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(separate));
  await show(unlink);assert.match(await dialog().innerText(),/已是独立/);await key('Escape');
  console.log('PASS in-place unlink, cancel, exact one-step undo/redo, locked and folded aliases preserved');
  await show(expand);
  const status=await dialog().innerText();
  assert.match(status,/增加 6 个独立音符/);assert.match(status,/8 次起音/);assert.match(status,/保留 2 个越界尾音/);
  if(process.env.NEONBS_SOURCE_QA)await dialog().screenshot({path:process.env.NEONBS_SOURCE_QA});
  await run(expand);
  const expanded=(await snapshot()).parsed;
  assert.equal(expanded.patterns.length,separate.patterns.length);
  assert.deepEqual(expanded.regions,separate.regions.map(r=>r.id==='r0'?{...r,loop:false}:r));
  assert.deepEqual(expanded.patterns.slice(0,25),start.patterns);
  assert.deepEqual(source(expanded).notes.map(n=>n.tick),[0,360,840,960,1320,1800,1920,2280,2760]);
  for(const k of ['tracks','tempos','timeSignatures','cycle','arrangementTrackGroups'])assert.deepEqual(expanded[k],start[k],k);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(separate));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(expanded));
  console.log('PASS 24 tracks, offset 360, 8 active notes plus hidden original, 2 full tails, overlap and timing maps unchanged');
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(expanded));
  await verifyExports(exportFile,expected,[[0,.5/q],[1440,.4/q]]);
  await location().click({position:{x:12,y:14}});await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  const roll=page.locator('.piano-viewport canvas');await roll.focus();
  await show('按条件选择音符');await dialog().getByLabel('音符条件',{exact:true}).selectOption('range');
  await dialog().getByLabel('最低音高',{exact:true}).fill('60');await dialog().getByLabel('最高音高',{exact:true}).fill('60');await settle();
  assert.match(await dialog().innerText(),/匹配 2 个音符/);
  await run('应用选择');await roll.focus();await key('ArrowUp');
  const edited=(await snapshot()).parsed;
  assert.deepEqual(source(edited).notes,source(expanded).notes.map(n=>n.tick===960||n.tick===1920 ? {...n,midi:61} : n));
  assert.deepEqual(edited.patterns.slice(0,25),start.patterns);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(expanded));
  console.log('PASS actual subsequent condition selection edits just the two materialized occurrences, leaves pre-crop source and all aliases untouched');
});
