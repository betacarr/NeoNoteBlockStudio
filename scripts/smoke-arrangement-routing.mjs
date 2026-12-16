// Production-renderer regression for simultaneous gesture listeners,
// folder vs ordinary file targets, and scrolling through mute/solo + reorder.
import assert from 'node:assert/strict';
import {desktop,makeProject} from './core-edit-harness.mjs';

const p=makeProject(24);
p.tracks.splice(3,0,{...p.tracks[0],id:'a',name:'Audio',kind:'audio'});
p.arrangementTrackGroups=[{id:'fold',name:'Folder',trackIds:['t5','t6'],collapsed:true}];
p.regions[23].start=64*p.ppq;
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,settle,key,snapshot,menu})=>{
  const base=strip((await snapshot()).parsed);
  const head=id=>page.locator('[data-testid=track-header][data-track-id="'+id+'"]');
  const lane=id=>page.locator('.arrangement-lane[data-track-id="'+id+'"]');
  const ruler=await page.locator('.arrangement-ruler').boundingBox();
  const range=page.getByTestId('arrangement-cycle-range');
  assert.equal(await range.count(),0);
  await page.mouse.move(ruler.x+32,ruler.y+4);await page.mouse.down();
  await page.mouse.move(ruler.x+210,ruler.y+4,{steps:6});
  await range.waitFor();await key('Escape');await page.mouse.up();await settle();
  assert.equal(await range.count(),0);
  assert.deepEqual(strip((await snapshot()).parsed),base);
  console.log('PASS real Escape cancels upper-ruler selection without creating a cycle');

  // Use Chromium File/DataTransfer objects. The two-file choice is cancelled
  // before decode: these routing checks require no audio host or download.
  async function drop(target,names) {
    const outcome=await target.evaluate(async(el,files)=>{
      const d=new DataTransfer();
      for (const name of files) d.items.add(new File([new Uint8Array(1024)],name));
      const rect=el.getBoundingClientRect();
      const send=type=>!el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:d,
        clientX:rect.left+26,clientY:rect.top+18}));
      // Chromium synthetic DataTransfer does not publish OS cursor state.
      // Read the actual arrangement's drag-over state before dropping.
      const over=send('dragover');
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const highlighted=el.closest('.arrangement').hasAttribute('data-file-drag-over');
      const dropped=send('drop');
      return {over,highlighted,dropped};
    },names);
    await settle();return outcome;
  }
  const files=['one.wav','two.wav'], dialog=page.getByRole('dialog',{name:'导入多个音频文件'});
  for(const t of [head('a'),lane('a')]) {
    assert.deepEqual(await drop(t,files),{over:true,highlighted:true,dropped:true});
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('button',{name:'在目标音频轨顺序排列'}).isEnabled(),true);
    await key('Escape');assert.equal(await dialog.count(),0);
  }
  assert.deepEqual(await drop(lane('t1'),['test.mid','test.wav']),{over:true,highlighted:true,dropped:true});
  await page.getByText(/请分别拖入音频与工程文件/).first().waitFor();
  for(const target of ['track-folder-header','track-folder-lane']) {
    assert.deepEqual(await drop(page.getByTestId(target),files),{over:true,highlighted:false,dropped:true});
    assert.equal(await dialog.count(),0);
  }
  assert.deepEqual(strip((await snapshot()).parsed),base);
  console.log('PASS two WAV files over lane/header keep target; mixed files rejected; both folder surfaces reject drops');

  await head('t0').locator('.track-name-button').click();
  const pos=()=>page.evaluate(()=>{
    const t=document.querySelector('.arrangement-scroll'), h=document.querySelector('.track-header-list');
    return [t.scrollTop,h.scrollTop,t.scrollLeft];
  });
  await page.locator('.arrangement-scroll').evaluate(t=>{t.scrollTop=t.scrollHeight;t.scrollLeft=120;});
  await page.waitForFunction(()=>document.querySelector('.track-header-list').scrollTop>350);
  await settle();const before=await pos();
  assert.equal(before[0],before[1]);assert.equal(before[2],120);
  for (const [title,field] of [['静音','muted'],['独奏','solo']]) {
    const control=head('t23').locator('button[title="'+title+'"]');
    await control.click();await settle();assert.equal(await control.getAttribute('aria-pressed'),'true');
    assert.deepEqual(await pos(),before,title+' scroll');
    const saved=(await snapshot()).parsed;
    assert.equal(saved.tracks.find(track=>track.id==='t23')[field],true);
    const source=await head('t23').boundingBox(),destination=await head('t22').boundingBox();
    await page.mouse.move(source.x+65,source.y+22);await page.mouse.down();
    await page.mouse.move(destination.x+65,destination.y+4,{steps:8});
    await page.mouse.up();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-testid=track-header]')).at(-1).dataset.trackId==='t22');
    await settle();assert.deepEqual(await pos(),before,title+' reorder scroll');
    await menu('undo');await menu('undo');
    assert.deepEqual(strip((await snapshot()).parsed),base);
    assert.deepEqual(await pos(),before,title+' undo scroll');
  }
  console.log('PASS real mute and solo followed by reorder and undo; bottom and horizontal scroll retained '+JSON.stringify(before));
});
