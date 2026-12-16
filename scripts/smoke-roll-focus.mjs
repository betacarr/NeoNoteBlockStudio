import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
p.patterns[1].notes=[note('left-crop',240,55),note('top',1920,66),note('other',2880,67),note('right-crop',3600,78)];
Object.assign(p.regions[1],{start:2*q,offset:q,length:2400});
p.regions[6].loop=true;
p.tracks[7].locked=true;p.regions[7].patternId='p8';
p.regions[9].patternId='p10';p.regions[20].patternId='p19';
p.arrangementTrackGroups=[{id:'folded',name:'Hidden',collapsed:true,trackIds:['t20','t21']}];
const strip=({modifiedAt,...rest})=>rest;
const eventsFor=doc=>doc.regions.flatMap(r=>doc.patterns.find(v=>v.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset&&n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));
await desktop(p,async({page,key,menu,button,snapshot,reopen,windowSize,exportFile,settle})=>{
  const base=await snapshot();
  const roll=()=>page.locator('.piano-viewport canvas');
  const target=()=>page.getByRole('combobox',{name:'钢琴卷帘写入片段',exact:true});
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const choose=async id=>{await target().selectOption(id);await settle();};
  const lens=async()=>{await button('仅显示写入片段').click();await settle();};
  const point=async(t,m)=>roll().evaluate((el,[t,m])=>{
    const r=el.getBoundingClientRect(), d=el.dataset;
    return {x:r.x+Number(d.keyboardWidth)+t*Number(d.zoom)/960-Number(d.scrollX),
      y:r.y+42+(127.5-m)*Number(d.rowHeight)-Number(d.scrollY),top:r.y};
  },[t,m]);
  const doubleClick=async(t,m)=>{const pt=await point(t,m);await page.mouse.dblclick(pt.x+5,pt.y);await settle();};
  const zoom=()=>roll().evaluate(el=>[el.dataset.zoom,el.dataset.rowHeight,el.dataset.scrollX,el.dataset.scrollY]);
  const verify=async(n,id)=>{
    assert.equal(await roll().getAttribute('data-roll-regions'),String(n));
    assert.equal(await target().inputValue(),id);
    assert.equal(await target().locator('option').count(),21);
    assert.ok(await button(n===1?'返回多片段':'仅显示写入片段').isVisible());
  };
  const initial=await revision();
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+a');await key(mod+'+Enter');
  await target().waitFor();await choose('r0');
  await button('显示全部音符').click();await settle();await roll().focus();
  await verify(21,'r0');
  const camera=await zoom();
  await doubleClick(3*q,66);
  await verify(1,'r1');
  assert.deepEqual(await zoom(),camera);
  assert.equal(await roll().getAttribute('data-roll-notes'),'2');
  assert.equal(await revision(),initial);
  console.log('PASS double-click cropped region from another track; 21 → 1; no time/zoom jump');
  await key(mod+'+a');await key('ArrowUp');
  const raised=structuredClone(base.parsed);
  for(const n of raised.patterns[1].notes)if(n.id==='top'||n.id==='other')n.midi++;
  assert.deepEqual(strip((await snapshot()).parsed),strip(raised));
  await verify(1,'r1');
  await key(mod+'+z');await verify(1,'r1');
  assert.deepEqual(strip((await snapshot()).parsed),strip(base.parsed));
  await menu('redo');await verify(1,'r1');
  assert.deepEqual(strip((await snapshot()).parsed),strip(raised));
  await key(mod+'+a');await key(mod+'+c');
  const pos=await point(2*q,67);
  await page.mouse.click(pos.x,pos.top+10);await settle();await key(mod+'+v');
  const pasted=await snapshot(), want=structuredClone(raised);
  const added=pasted.parsed.patterns[1].notes.slice(4);
  assert.equal(added.length,2);
  want.patterns[1].notes.push(...[1,2].map((i,j)=>({...raised.patterns[1].notes[i],tick:(j+1)*q,id:added[j].id})));
  assert.deepEqual(strip(pasted.parsed),strip(want));
  await verify(1,'r1');await key('Escape');await verify(21,'r0');
  console.log('PASS focused Ctrl+A, transpose, undo/redo, clipped copy-paste, Esc restores original write target');
  const safe=await revision();
  for(const id of ['r6','r8','r9','r19']){
    await choose(id);await lens();await verify(1,id);
    assert.equal(await page.locator('.target-warning').innerText(),id==='r8'||id==='r19'?'已锁定':'关联只读');
    await key(mod+'+a');await key('Delete');await key('ArrowUp');await key(mod+'+v');
    assert.equal(await revision(),safe);
    await button('返回多片段').click();await settle();await verify(21,id);
  }
  await choose('r1');await lens();await choose('r4');await verify(21,'r4');
  await button('选择音符').click();await settle();
  await doubleClick(q,56);await verify(1,'r2');
  await doubleClick(2*q,61);await verify(21,'r4');
  assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  console.log('PASS linked, loop, locked, folded; changing write target or double-clicking selection-tool background restores overview');
  // A draw selects a temporary note ID on pointerdown, before any projected
  // occurrence exists. That is not a restored selection from another source.
  await button('绘制音符').click();await choose('r4');await lens();
  const draft=await point(2*q,63);
  await page.mouse.move(draft.x+1,draft.y);await page.mouse.down();await settle();
  try {
    await verify(1,'r4');await key('Escape');await verify(1,'r4');
  } finally { await page.mouse.up(); }
  assert.equal(await revision(),safe);
  await page.mouse.click(draft.x+1,draft.y);await settle();await verify(1,'r4');
  const painted=(await snapshot()).parsed;
  const addedNote=painted.patterns[4].notes.find(n=>n.id!=='n4');
  assert.equal(addedNote?.midi,63);assert.equal(addedNote?.tick,2*q);
  await key(mod+'+z');await verify(1,'r4');
  assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  await key('Escape');await verify(21,'r4');
  // Neither drawing an empty cell twice nor erasing an existing note is
  // a request to enter another region.
  await doubleClick(2*q,63);await verify(21,'r4');
  const drawn=await snapshot();assert.equal(drawn.parsed.patterns[4].notes.length,2);
  await key(mod+'+z');
  await button('擦除音符').click();await settle();
  await doubleClick(q,56);await verify(21,'r4');
  assert.equal((await snapshot()).parsed.patterns[2].notes.length,0);
  await key(mod+'+z');assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  console.log('PASS draft IDs, Esc during draw, source-only paint, undo and eraser gestures');
  await windowSize(1050,720);
  await choose('r6');await lens();
  const compact=await page.locator('.multi-roll-target').evaluate(el=>{
    const active=el.querySelector('.target-scope'), status=el.querySelector('.target-warning');
    return {width:el.querySelector('.target-summary').clientWidth,active:active.scrollWidth<=active.clientWidth+1,
      warning:status.scrollWidth<=status.clientWidth+1};
  });
  assert.ok(compact.width>=40&&compact.active&&compact.warning,JSON.stringify(compact));
  page=await reopen(pasted.file);
  assert.equal(await button('返回多片段').count(),0);
  assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  await verifyExports(exportFile,eventsFor(want));
  console.log('PASS transient scope is not saved, real restart + exports match');
  // Restoring a two-source selection must never leave the second source
  // selected but invisible after an undo across the focus boundary.
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await page.locator('[data-testid=region][data-region-id=r2]').click({modifiers:['Shift'],position:{x:14,y:15}});
  await key(mod+'+Enter');await target().waitFor();await roll().focus();
  assert.equal(await roll().getAttribute('data-roll-regions'),'2');
  await key(mod+'+a');await key('ArrowUp');await lens();
  assert.equal(await roll().getAttribute('data-roll-regions'),'1');
  await key(mod+'+z');
  assert.equal(await roll().getAttribute('data-roll-regions'),'2');
  assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  console.log('PASS history restored a two-source selection and the full edited view together');
});
