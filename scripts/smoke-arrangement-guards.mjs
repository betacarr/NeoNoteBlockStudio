// Run against the built application: node scripts/smoke-arrangement-guards.mjs.
import assert from 'node:assert/strict';
import {desktop,makeProject,mod} from './core-edit-harness.mjs';

const p=makeProject();
p.tracks[1].locked=true;
p.instruments.push({...p.instruments[0],id:'bell',nbsIndex:7,name:'Bell'});
p.tracks[2].instrumentId='bell';
p.arrangementTrackGroups=[{id:'fold',trackIds:['t21','t22'],collapsed:true,name:'Folded'}];
const wav=Buffer.alloc(44+76800);
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(48000,24);wav.writeUInt32LE(96000,28);
wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
p.assets.push({id:'asset',name:'Blank.wav',mime:'audio/wav',data:wav.toString('base64')});
p.tracks.splice(3,0,...[0,1].map(i=>({...p.tracks[0],id:'a'+i,name:'Audio '+i,kind:'audio',locked:!!i})));
p.audioClips=[0,1].map(i=>({id:'wav'+i,trackId:'a'+i,assetId:'asset',name:'Blank '+i,start:0,offsetSeconds:0,durationSeconds:.75}));
const strip=({modifiedAt,...project})=>project;
const ids=(data,kind)=>data[kind].map(record=>record.id);
const issues=[];
await desktop(p,async({page,menu,key,settle,snapshot,reopen})=>{
  const midi=i=>page.locator('[data-testid=region][data-region-id="r'+i+'"]');
  const audio=i=>page.locator('[data-audio-clip-id="wav'+i+'"]');
  const saved=async()=>strip((await snapshot()).parsed);
  const baseline=await saved();
  const chosen=kind=>page.locator(kind==='regions'?'.region.selected':'.audio-region.selected').count();
  const focus=async()=>{await page.locator('.arrangement').focus();await settle();};
  async function choose(locator,shift=false){
    await locator.click({position:{x:16,y:14},modifiers:shift?['Shift']:[]});await settle();
  }
  for (const [kind,clip,expected] of [
    ['regions',midi,['r1','r21','r22']],['audioClips',audio,['wav1']],
  ]) {
    await choose(clip(0));await key(mod+'+a');
    const visible=baseline[kind].length-expected.length;
    assert.equal(await chosen(kind),visible,kind+' select-all scope');
    await key('Delete');
    const deleted=await saved();
    assert.deepEqual(ids(deleted,kind),expected,kind+' select-all skip locked and folded');
    assert.deepEqual(deleted.assets,baseline.assets);
    await menu('undo');assert.deepEqual(await saved(),baseline);
    // Force a new selection instead of toggling a member of the restored set.
    await choose(clip(1));await choose(clip(0));await choose(clip(1),true);
    assert.equal(await chosen(kind),2,kind+' explicit mixed selection');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    assert.equal(await page.getByRole('menuitem',{name:/^删除所选/}).isDisabled(),true);
    await key('Escape');await focus();
    for (const shortcut of ['Delete','Backspace']) {
      assert.equal(await chosen(kind),2,kind+' before '+shortcut);
      const revision=await page.locator('.studio').getAttribute('data-revision');
      await key(shortcut);
      const notice=await page.locator('.status-message').innerText();
      const after=await saved();
      const loss=ids(baseline,kind).filter(id=>!ids(after,kind).includes(id));
      console.log(kind+' mixed lock '+shortcut+': lost '+JSON.stringify(loss)+'; menu disabled');
      if (loss.length) {
        issues.push([kind,shortcut,loss]);await menu('undo');
        assert.deepEqual(await saved(),baseline);
      } else {
        assert.equal(await page.locator('.studio').getAttribute('data-revision'),revision);
        assert.match(notice,/锁定/,kind+' rejection must explain the lock');
        assert.deepEqual(after,baseline);
        assert.equal(await chosen(kind),2,kind+' must preserve explicit selection');
      }
    }
    if (!issues.length) {
      await menu('redo');assert.deepEqual(await saved(),deleted,kind+' redo survived both no-ops');
      await menu('undo');assert.deepEqual(await saved(),baseline);
    }
  }
  assert.deepEqual(issues,[],'keyboard Delete must agree with the disabled menu');
  const filter=page.locator('.arrangement-heading .track-instrument-filter select');
  await choose(midi(0));await choose(midi(2),true);assert.equal(await chosen('regions'),2);
  await filter.selectOption('bell');await settle();assert.equal(await chosen('regions'),1);
  await focus();await key('Delete');const result=await snapshot();
  assert.deepEqual(ids(result.parsed,'regions'),ids(baseline,'regions').filter(id=>id!=='r2'));
  assert.deepEqual(result.parsed.audioClips,baseline.audioClips);
  await menu('undo');assert.deepEqual(await saved(),baseline);
  page=await reopen(result.file);
  assert.deepEqual(await saved(),strip(result.parsed));
  console.log('PASS 26 tracks: select-all, Shift mixed lock refusal, visibility change, undo/redo, fresh NBSX');
});
