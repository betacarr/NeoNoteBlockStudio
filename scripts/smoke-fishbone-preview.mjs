import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { desktop, makeProject, mod, note } from './core-edit-harness.mjs';

const p=makeProject(24);
p.name='Double spine / 24 voices';
p.tracks[0].delay={enabled:true,mode:'tail',timeUnit:'seconds',interval:.3,feedback:.75,wet:1,panMode:'left-right',
  panAmount:.7,attack:0,decay:.25,sustain:.7,release:.5,releaseOffset:0,tail:1.2};
for(const [i,pattern] of p.patterns.entries()){
  if(!i)pattern.notes=[{...note('test-note',0,60,960),velocity:1}];
  else pattern.notes[0].tick=2880;
}
p.tracks[1].locked=true;

const clean=({modifiedAt,...rest})=>rest;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const expectedPan=[100,30,170,30,170,...Array(23).fill(100)];
const trace=process.env.NEONBS_QA_FISHBONE_ROOT;
await desktop(p,async({page,settle,key,reopen,menu,snapshot,exportFile,readLastExport,windowSize})=>{
  const dialog=()=>page.getByRole('dialog',{name:'鱼骨布局预览'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const snap=async suffix=>{if(trace) await dialog().screenshot({path:path.join(trace,'fishbone-'+suffix+'.png')});};
  const panel=()=>page.locator('details.effect-fold').first();
  const opener=()=>button('鱼骨布局预览…');
  const open=async()=>{
    if(!await panel().evaluate(el=>el.open))await panel().locator('summary').click();
    await opener().click();await settle();await dialog().waitFor();
  };
  const close=async()=>{
    await key('Escape');await dialog().waitFor({state:'detached'});
    assert.equal(await opener().evaluate(el=>el===el.ownerDocument.activeElement),true);
  };
  const rows=()=>dialog().getByRole('option').evaluateAll(els=>els.map(e=>[e.dataset.side,+e.dataset.time,+e.dataset.target]));
  const statuses=()=>dialog().locator('[data-layout]').getAttribute('data-layout');
  const fit=async()=>{
    const sizes=await dialog().evaluate(box=>{
      const issues=[];
      for(const el of [box,...box.querySelectorAll('.fb-preview,.fb-tabs,.fb-columns,.fb-steps,.fb-list,.fb-head,[role="option"],.fb-detail')]){
        if(el.scrollWidth>el.clientWidth+1||el.clientHeight<=0)issues.push([el.className,el.clientWidth,el.scrollWidth,el.clientHeight]);
      }
      if(box.getBoundingClientRect().bottom>innerHeight||box.getBoundingClientRect().right>innerWidth)issues.push('viewport');
      return issues;
    });
    assert.deepEqual(sizes,[]);
  };
  const exports=async()=>{
    const mid=await exportFile('mid'),midHash=hash(await readLastExport());
    const nbs=await exportFile('nbs','bpm-7.5',expectedPan,false),nbsHash=hash(await readLastExport());
    assert.equal(nbs.notes.length,28);return {mid,nbs,midHash,nbsHash};
  };
  const selectRegion=async i=>{await page.locator('[data-testid=region][data-region-id=r'+i+']').click({position:{x:12,y:14}});await settle();};
  const verify=async()=>{
    assert.equal(await statuses(),'complete');
    assert.deepEqual(await rows(),['D','L','R','L','R'].map((side,i)=>[side,i*300,.75**i]));
    assert.deepEqual(await dialog().locator('[data-rt]').evaluateAll(els=>els.map(el=>[Number(el.dataset.rt),Number(el.dataset.spineRt)])),[[0,0],[3,2],[6,6],[9,8],[12,10]]);
    const details=dialog().getByTestId('fishbone-inspection');
    assert.match(await details.innerText(),/主脊 8.*相位 0.*续接 1/);
    await dialog().getByRole('listbox').press('End');await settle();
    assert.match(await details.innerText(),/主脊 10.*相位 1.*续接 1/);
    await dialog().locator('[data-rt="3"] .fb-end').click();await settle();
    assert.match(await details.innerText(),/左湿 1/);
    await fit();
  };
  const base=await snapshot(), old=await exports();
  await windowSize(1080,720);await selectRegion(0);await key(mod+'+Enter');
  await page.locator('.piano-viewport canvas').focus();await key(mod+'+a');
  await open();await verify();
  assert.match(await dialog().innerText(),/选中原音/);
  await snap('current');
  await button('验证短谱').click();await settle();
  assert.equal((await rows()).length,20);assert.equal(await dialog().locator('[data-endpoint]').count(),20);
  assert.match(await dialog().innerText(),/868 个方块/);await fit();
  await dialog().getByRole('listbox').press('End');await settle();
  assert.ok(await dialog().getByRole('listbox').evaluate(el=>el.scrollTop>0&&el.lastElementChild.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1));
  await snap('reference');
  await button('当前轨').click();await settle();await verify();await close();
  assert.deepEqual(clean((await snapshot()).parsed),clean(base.parsed));
  console.log('PASS 24 tracks / selected note + shared 868-block case / keyboard, pointer, focus, short viewport');
  const pan=()=>page.getByLabel('Delay 回声声像');
  await pan().selectOption('right-left');await settle();await open();
  assert.deepEqual((await rows()).map(r=>r[0]),['D','R','L','R','L']);await close();
  await pan().selectOption('center-right');await settle();await open();
  assert.equal(await statuses(),'rejected');assert.deepEqual((await rows()).map(r=>r[0]),['D','C','R','L','R']);
  assert.equal(await dialog().locator('[data-endpoint]').count(),0);
  assert.match(await dialog().innerText(),/居中湿声/);await fit();await snap('center');await close();
  await menu('undo'); await open();assert.deepEqual((await rows()).map(r=>r[0]),['D','R','L','R','L']);await close();
  await menu('undo');const saved=await snapshot();
  assert.deepEqual(clean(saved.parsed),clean(base.parsed));
  console.log('PASS changing actual pan mode recomputes projected spines; centered hit visibly rejected, no phantom block, clean undo stack');
  page=await reopen(saved.file);await windowSize(1440,900);
  await selectRegion(1);await open();
  assert.match(await dialog().innerText(),/Voice 1/);assert.match(await dialog().innerText(),/旁路/);
  await button('验证短谱').click();await settle();await fit();await close();
  await selectRegion(0);await open();await verify();await close();
  assert.deepEqual(clean((await snapshot()).parsed),clean(base.parsed));
  const latest=await exports();assert.deepEqual(latest,old);
  console.log('PASS changing real track and reopening native project; read-only for locked source; identical MIDI and NBS: '+old.midHash+' / '+old.nbsHash);
});
