import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

// The old project panel hard-coded 66 and treated all 24 tracks as out of range.
const p=makeProject(),q=p.ppq;
p.instruments[0].rootMidi=42;
for(const [i,pt] of p.patterns.entries()) pt.notes[0].midi=42+i%8;
p.patterns[0].notes=[note('ok30',0,30),note('ok42',480,42),note('ok54',q,54),note('high',2*q,55),note('low',3*q,20)];
p.patterns[1].notes=[note('high2',q,55)];
p.tempos.push({tick:2*q,bpm:150});p.timeSignatures.push({tick:2*q,numerator:5,denominator:8});
const expected=structuredClone(p);expected.patterns[0].notes[4].midi=30;
expected.patterns[0].notes[3].midi=54;expected.patterns[1].notes[0].midi=54;
const events=expected.patterns.flatMap((pt,track)=>pt.notes.map(n=>({track,tick:n.tick,midi:n.midi,duration:n.duration})));
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,settle,snapshot,reopen,windowSize,exportFile})=>{
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  const hints=async()=>{
    await page.locator('.warning-count').click();
    const panel=page.locator('.diagnostic-list');await panel.waitFor();
    const items=await panel.locator('.warning').allTextContents();
    await key('Escape');return items;
  };
  const edit=async label=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:new RegExp('^'+label)}).click();await settle();
  };
  const shift=async (kind,count,by)=>{
    await page.locator('.piano-viewport canvas').focus();await edit('按条件选择音符');
    const a=page.getByRole('dialog',{name:'按条件选择音符'});
    await a.getByLabel('音符条件',{exact:true}).selectOption('block-range');
    await a.getByLabel('音域问题',{exact:true}).selectOption(kind);await settle();
    assert.ok((await a.innerText()).includes('匹配 '+count+' 个音符'));
    await a.getByRole('button',{name:'应用选择',exact:true}).click();await settle();
    await edit('所选音符统一移调');
    const b=page.getByRole('dialog',{name:'所选音符统一移调'});
    await b.getByRole('button',{name:'预览最近可用值 '+by,exact:true}).click();await settle();
    await b.getByRole('button',{name:'应用移调',exact:true}).click();await settle();
  };
  const original=(await snapshot()).parsed,revision=Number(await rev());
  const before=await hints();
  assert.equal(before.length,2);assert.match(before[0],/3 个音符超出/);assert.match(before[1],/1 个音符超出 NBS/);
  assert.equal(Number(await rev()),revision);
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:18,y:18}});
  await key(mod+'+a');await key(mod+'+Enter');await page.locator('.piano-viewport canvas').waitFor();
  await windowSize(1050,720);await shift('format',1,'+10');
  const afterFirst=await hints();assert.equal(afterFirst.length,1);assert.match(afterFirst[0],/2 个音符超出/);
  await shift('high',2,'-1');assert.deepEqual(await hints(),[]);
  const done=await snapshot();assert.deepEqual(strip(done.parsed),strip({...original,patterns:expected.patterns}));
  assert.equal(Number(await rev()),revision+2);
  console.log('PASS project panel under root 42: 3 outside + 1 clipped key → 2 outside → 0; no false positives from 24 tracks');
  await menu('undo');assert.deepEqual(await hints(),afterFirst);await menu('undo');assert.deepEqual(await hints(),before);
  assert.deepEqual(strip((await snapshot()).parsed),strip(original));
  await menu('redo');await menu('redo');page=await reopen(done.file);
  assert.deepEqual(await hints(),[]);assert.deepEqual(strip((await snapshot()).parsed),strip(done.parsed));
  console.log('PASS unchanged neighbors and exact range edges, two-step undo/redo and NBSX reopen at custom root');
  await verifyExports(exportFile,events,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[2*q,5,8]]);
});
