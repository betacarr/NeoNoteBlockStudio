// Optional production soak test. Wall times include menu automation and at
// least two animation frames; report them, don't fail slower computers.
import assert from 'node:assert/strict';
import {desktop,makeProject,mod,note,verifyExports} from './core-edit-harness.mjs';
const p=makeProject(32),count=625;
const perf={};
const checkTime=async(label,run)=>{
  const start=performance.now();await run();perf[label]=Math.round(performance.now()-start);
};
for(const [i,track] of p.tracks.entries()){
  track.midiChannel=i%16;
  const r=p.regions[i],pattern=p.patterns[i];
  r.start=i%3*120;r.offset=i%4*120;
  r.length=pattern.length=(count+16)*240;
  pattern.notes=Array.from({length:count},(_,j)=>note('long-'+i+'-'+j,960+j*240-r.start+r.offset,54+i%21,96));
}
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,settle,windowSize,snapshot,reopen,exportFile})=>{
  page.setDefaultTimeout(20000);
  const before=(await snapshot()).parsed;
  await windowSize(1300,820);
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:18,y:18}});
  await key(mod+'+a');
  await checkTime('openRoll',async()=>{await key(mod+'+Enter');await page.locator('.piano-viewport canvas').focus();await settle();});
  const dialog=()=>page.getByRole('dialog',{name:'音符事件表'});
  const click=async name=>{await dialog().getByRole('button',{name,exact:true}).click();await settle();};
  const list=()=>dialog().getByRole('listbox');
  const search=()=>dialog().getByLabel('搜索音符事件');
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  await checkTime('openTable',async()=>{
    await page.getByRole('menuitem',{name:'音符事件表…',exact:true}).click();await list().waitFor();await settle();
  });
  assert.match(await dialog().innerText(),/20000 个事件/);
  await list().focus();await key('End');
  const rows=list().getByRole('option');
  assert.ok(await rows.count()<=18);
  assert.equal(await rows.last().getAttribute('aria-posinset'),'20000');
  await checkTime('findTick',async()=>{await search().fill('@960');await settle();});
  assert.match(await dialog().innerText(),/32 个事件/);
  await search().clear();await settle();await list().focus();
  await checkTime('selectAll',()=>key(mod+'+a'));assert.match(await dialog().innerText(),/已选 20000/);
  await checkTime('openTime',()=>click('时间微调…'));
  await checkTime('preview',async()=>{
    await dialog().getByLabel('起音 tick').fill('120');await dialog().getByText(/调整 20000 个音符/).waitFor();await settle();
  });
  await checkTime('apply',async()=>{await click('应用时间');await dialog().waitFor({state:'hidden'});});
  const expected=structuredClone(before);
  for(const pattern of expected.patterns)for(const n of pattern.notes)n.tick+=120;
  assert.deepEqual(strip((await snapshot()).parsed),strip(expected));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(before));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(expected));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(expected));
  const events=expected.regions.flatMap((r,track)=>expected.patterns[track].notes.map(n=>({
    track,tick:n.tick+r.start-r.offset,midi:n.midi,duration:n.duration,
  })));
  await verifyExports(exportFile,events);
  console.log('PASS 32 tracks, 20000 events filtered/retimed across cropped offsets, single undo, redo, save/reopen, ms:',JSON.stringify(perf));
});
