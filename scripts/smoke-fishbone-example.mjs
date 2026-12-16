import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { desktop, makeProject } from './core-edit-harness.mjs';

const tmp=await mkdtemp(path.join(tmpdir(),'neonbs-fishbone-'));
const file=path.join(tmp,'NeoNBS-Fishbone-Demo.nbsx');
execFileSync(process.execPath,['scripts/create-fishbone-example.mjs',file]);
const original=await readFile(file);
const checksum=createHash('sha256').update(original).digest('hex');
assert.equal(checksum,'ab0783b41a117d087c44ace237ee00221df1bfee57ffdb316ab4090fc5eaa164');

await desktop(makeProject(),async({reopen,button,key,settle,windowSize,snapshot})=>{
  const page=await reopen(file);
  await windowSize(1280,760);
  const fold=page.locator('details.effect-fold').first();
  for(const [i,route] of ['DLRLR','DRLRL','DCLRL'].entries()){
    await page.locator('[data-testid=region][data-region-id=r'+i+']').click({position:{x:12,y:14}});
    await settle();
    if(!await fold.evaluate(el=>el.open))await fold.locator('summary').click();
    await button('鱼骨布局预览…').click();await settle();
    const modal=page.getByRole('dialog',{name:'鱼骨布局预览'});
    const state=await modal.locator('[data-layout]').getAttribute('data-layout');
    assert.equal(state,i===2?'rejected':'complete');
    const strikes=await modal.getByRole('option').evaluateAll(els=>els.map(el=>[el.dataset.side,+el.dataset.time]));
    assert.equal(strikes.map(h=>h[0]).join(''),route);
    assert.deepEqual(strikes.map(h=>h[1]),[0,300,600,900,1200]);
    if(process.env.NEONBS_QA_FISHBONE_ROOT) await modal.screenshot({path:path.join(process.env.NEONBS_QA_FISHBONE_ROOT,'fishbone-example-'+i+'.png')});
    await key('Escape');
    console.log('PASS demo: track',i+1,state,route);
  }
  const save=await snapshot();
  assert.deepEqual(save.parsed.tracks.map(t=>t.delay.panMode),['left-right','right-left','center-left']);
  assert.deepEqual(await readFile(file),original);
});
console.log('PASS generated NBSX opened through isolated desktop file launch: '+checksum);
