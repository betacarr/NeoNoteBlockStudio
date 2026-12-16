import assert from 'node:assert/strict';
import { desktop,makeProject,mod } from './core-edit-harness.mjs';

const p=makeProject(96);
p.instruments.push({...p.instruments[0],id:'pling',name:'叮咚',englishName:'Pling',nbsIndex:15});
p.tracks[81].instrumentId='pling';
p.tracks[81].name='弦乐高音';p.tracks[82].name='弦乐高音';
p.tracks[91].locked=true;
p.regions[95].start=240*p.ppq;
p.arrangementTrackGroups=[
  {id:'folded',name:'合唱',trackIds:['t11','t12','t13'],collapsed:true},
  {id:'strings',name:'和声',trackIds:['t80','t81','t82'],collapsed:false},
];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,snapshot,settle,reopen,windowSize,exportFile})=>{
  const initial=(await snapshot()).parsed;
  const dialog=()=>page.getByRole('dialog',{name:'搜索并选择轨道'});
  const query=()=>dialog().getByLabel('查找轨道');
  const hits=()=>dialog().getByRole('option');
  const selected=()=>dialog().getByRole('option',{selected:true});
  const open=async(s='')=>{
    await key(mod+'+Alt+t');await query().waitFor();
    assert.ok(await query().evaluate(e=>document.activeElement===e));
    if(s) await query().fill(s);
  };
  const choose=async(i,modifiers=[])=>page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:18,y:18}});
  const scroll=()=>page.locator('.arrangement-scroll');
  const state=async()=>page.evaluate(()=>{
    const tl=document.querySelector('.arrangement-scroll'), headers=document.querySelector('.track-header-list');
    const chosen=document.querySelector('[data-testid=track-header].active');
    const r=tl.getBoundingClientRect(), h=chosen?.getBoundingClientRect();
    return {view:document.querySelector('.editor-panels').dataset.view,clipCount:document.querySelectorAll('.region.selected').length,
      y:tl.scrollTop,headerY:headers.scrollTop,x:tl.scrollLeft,marked:[...document.querySelectorAll('.track-header.selection-track')].map(el=>el.dataset.trackId),
      active:chosen?.dataset.trackId,visible:h&&h.top>=r.top+25&&h.bottom<=r.top+tl.clientHeight+1,
      position:document.querySelector('[data-testid=transport-position]').innerText,
      focus:document.activeElement?.closest('[data-editor-area]')?.dataset.editorArea};
  });
  await windowSize(1120,755);
  await choose(0);await choose(1,[mod]);const before=await state();
  await page.getByRole('menuitem',{name:'轨道',exact:true}).click();
  await page.getByRole('menuitem',{name:'搜索并选择轨道…',exact:true}).click();
  await query().waitFor();assert.ok(await hits().count()<=14);
  assert.match(await dialog().innerText(),/96 \/ 96 轨/);
  await query().fill('＃１２');
  assert.ok(await selected().isDisabled());
  assert.match(await dialog().getByRole('status').innerText(),/展开「合唱」/);
  await key('Enter');assert.ok(await dialog().isVisible());
  await query().fill('#150');await key('Enter');
  assert.equal(await hits().count(),0);
  await dialog().getByRole('button',{name:'清除轨道搜索'}).click();
  await key('PageDown');
  assert.ok(Number(await selected().getAttribute('aria-posinset'))>=7);
  assert.equal(await query().getAttribute('aria-activedescendant'),await selected().getAttribute('id'));
  await query().fill('和声 弦乐');assert.equal(await hits().count(),2);
  await key('ArrowDown');assert.match(await selected().innerText(),/83/);
  await key('Escape');assert.equal((await state()).clipCount,before.clipCount);
  assert.equal((await state()).active,before.active);
  await scroll().evaluate(el=>el.scrollLeft=410);await settle();
  const scrolled=await state();assert.ok(scrolled.x>200);
  await open('和声 Pling');assert.equal(await hits().count(),1);
  if(process.env.NEONBS_SEARCH_QA){await query().fill('');await key('PageDown');await settle();
    await dialog().screenshot({path:process.env.NEONBS_SEARCH_QA});await query().fill('和声 Pling');}
  await query().dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true});
  assert.ok(await dialog().isVisible());
  await key('Enter');await settle();let found=await state();
  assert.equal(found.view,'split');
  assert.equal(found.active,'t81');assert.deepEqual(found.marked,['t81']);
  assert.ok(found.visible,JSON.stringify(found));assert.equal(found.focus,'arrangement');
  assert.ok(found.y>3000);assert.equal(found.y,found.headerY);assert.equal(found.x,scrolled.x);
  assert.equal(found.position,before.position);assert.equal(found.clipCount,0);
  await key('Delete');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  // Repeating a search for the same track must be an explicit navigation
  // request, not swallowed as an unchanged selection after a manual scroll.
  await scroll().evaluate(el=>el.scrollTop=0);await settle();
  assert.equal((await state()).y,0);
  await open('82');await selected().click();await settle();await settle();
  found=await state();assert.ok(found.visible,JSON.stringify(found));assert.equal(found.active,'t81');
  assert.equal(found.x,scrolled.x);assert.equal(found.y,found.headerY);
  await page.getByLabel('编曲区乐器筛选',{exact:true}).selectOption('pling');
  await menu('search-track');await query().fill('#92');
  assert.ok(await selected().isDisabled());assert.match(await dialog().getByRole('status').innerText(),/音色筛选/);
  await key('Enter');await key('Escape');assert.equal(await page.getByLabel('编曲区乐器筛选',{exact:true}).inputValue(),'pling');
  await page.getByLabel('编曲区乐器筛选',{exact:true}).selectOption('');
  await scroll().evaluate(el=>{el.scrollTop=0;el.scrollLeft=0;});await settle();
  await choose(0);await choose(1,[mod]);await key(mod+'+Enter');await page.locator('.piano-viewport canvas').focus();
  await key(mod+'+a');await open('#92');assert.match(await selected().innerText(),/锁定/);
  await key('Escape');assert.equal((await state()).view,'piano');
  await key(mod+'+Shift+p');await page.getByLabel('搜索命令').fill('查找轨道');await key('Enter');
  await query().fill('#92');await key('Enter');await settle();
  found=await state();
  assert.equal(found.view,'arrangement');assert.equal(found.active,'t91');
  assert.deepEqual(found.marked,['t91']);assert.equal(found.y,found.headerY);
  assert.ok(found.visible,JSON.stringify(found));assert.equal(found.clipCount,0);
  await key('Delete');
  const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(initial));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  assert.equal(midi.notes.filter(n=>n.on).length,96);assert.equal(nbs.notes.length,96);
  console.log('PASS 96-track search: by real number/name/group/instrument, folded and filtered guards, Chinese IME, cancel, same-id re-locate, preserved X and playhead, no stale Delete, piano-only to arrangement, locked track, reopen and 96 MIDI/NBS attacks');
});
