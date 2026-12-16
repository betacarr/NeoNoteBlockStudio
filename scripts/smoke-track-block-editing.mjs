import assert from 'node:assert/strict';
import { desktop, makeProject, mod, verifyExports } from './core-edit-harness.mjs';

const p=makeProject();
p.tracks[4].locked=true;
p.arrangementTrackGroups=[
  {id:'drums',name:'Drums',trackIds:['t8','t9','t10','t11'],collapsed:false},
  {id:'folded',name:'Hidden',trackIds:['t17','t18','t19'],collapsed:true},
];
p.cycle={start:0,end:8*p.ppq,enabled:false};
for(const [i,start] of [[0,6],[2,4]])p.regions.push({...p.regions[i],id:'extra'+i,start:start*p.ppq});
const expected=p.regions.map(r=>({track:Number(r.trackId.slice(1)),tick:r.start+p.ppq,midi:54+Number(r.trackId.slice(1))}));
const initial=p.tracks.map((_,i)=>i).filter(i=>i<17||i>19);
const ordered=[1,3,0,2,...initial.slice(4)];

await desktop(p,async({page,settle,key,menu,snapshot,exportFile,reopen})=>{
  const h=i=>page.locator('[data-testid="track-header"][data-track-id="t'+i+'"]');
  const region=i=>page.locator('[data-testid="region"][data-region-id="r'+i+'"]');
  const click=(i,modifiers=[])=>h(i).locator('.track-name-button').click({modifiers});
  const choose=(i,modifiers=[])=>region(i).click({modifiers,position:{x:24,y:18}});
  const selected=async()=>page.locator('.region.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.regionId).sort());
  const marked=async()=>page.locator('.track-header.selection-track').evaluateAll(nodes=>nodes.map(n=>n.dataset.trackId).sort());
  const order=async()=>page.getByTestId('track-header').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.trackId.slice(1))));
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const left=()=>page.locator('.arrangement-scroll').evaluate(e=>e.scrollLeft);
  const align=async()=>{
    await page.waitForTimeout(215);await settle();
    const delta=await page.evaluate(()=>{
      const headers=[...document.querySelectorAll('[data-sort-row-id]')],lanes=[...document.querySelectorAll('[data-sort-track-id]')];
      return Math.max(...headers.map((h,i)=>h.dataset.sortRowId!==lanes[i]?.dataset.sortTrackId?999:
        Math.abs(h.getBoundingClientRect().top-lanes[i].getBoundingClientRect().top)));
    });
    assert.ok(delta<=1, 'header/timeline misalignment '+delta);
  };
  const drag=async(from,to,{cancel=false,blocked=false}={})=>{
    const a=await h(from).boundingBox(),b=await h(to).boundingBox();
    assert.ok(a&&b);
    await page.mouse.move(a.x+53,a.y+16);await page.mouse.down();
    await page.mouse.move(b.x+53,b.y+43,{steps:10});
    await settle();
    assert.equal(await page.locator('.track-header.track-sort-source').count(),blocked?0:2);
    assert.equal(await page.locator('.track-drop-after').count(),blocked?0:2);
    if(cancel)await key('Escape');
    await page.mouse.up();await align();
  };
  const rev=await revision();
  await choose(0);await choose(2,[mod]);await settle();
  assert.deepEqual(await selected(),['r0','r2']);
  await choose(0,[mod]);assert.deepEqual(await selected(),['r2']);
  await choose(2,[mod]);assert.deepEqual(await selected(),[]);
  await choose(2);await choose(0,['Shift']);assert.deepEqual(await selected(),['r0','r2']);
  const r0=await region(0).boundingBox(),r1=await region(1).boundingBox();
  await page.keyboard.down(mod);
  await page.mouse.move(r0.x+32,r0.y+17);await page.mouse.down();
  await page.mouse.move(r1.x+47,r1.y+23,{steps:6});
  await page.getByTestId('region-marquee').waitFor();
  await page.mouse.up();await page.keyboard.up(mod);await settle();
  assert.deepEqual(await selected(),['r0','r1']);
  assert.equal(await revision(),rev);
  console.log('PASS Ctrl/Cmd toggle add/remove/last, Shift toggle, Ctrl/Cmd drag preserved');
  await click(2);await click(0,[mod]);assert.deepEqual(await marked(),['t0','t2']);
  await h(2).locator('.track-number').click();
  assert.deepEqual(await marked(),['t0','t2']);
  assert.ok(await h(2).evaluate(el=>el.classList.contains('active')));
  const chooseScope=async(name)=>{
    await h(0).click({button:'right',position:{x:24,y:21}});
    await page.getByRole('menuitem',{name}).click();await settle();
  };
  await chooseScope(/选中所选轨道的 MIDI 片段/);
  assert.deepEqual(await selected(),['extra0','extra2','r0','r2']);
  await chooseScope(/仅选中循环内完整片段/);
  assert.deepEqual(await selected(),['extra2','r0','r2']);
  await click(4,[mod]);await chooseScope(/选中所选轨道的 MIDI 片段/);
  assert.deepEqual(await selected(),['extra0','extra2','r0','r2']);
  assert.equal(await revision(),rev);
  console.log('PASS track-number focus preserved selection; track/locator scopes skip locked track and crossing regions');
  await click(2);await click(0,[mod]);
  const x=await left();
  await drag(2,3,{cancel:true});assert.deepEqual(await order(),initial);assert.equal(await revision(),rev);
  await drag(2,3);assert.deepEqual(await order(),ordered);assert.equal(await left(),x);
  assert.deepEqual(await marked(),['t0','t2']);
  await key(mod+'+z');await align();assert.deepEqual(await order(),initial);
  await menu('redo');await align();assert.deepEqual(await order(),ordered);
  await h(0).focus();await key('ArrowDown');await align();
  assert.deepEqual(await order(),[1,3,4,0,2,...initial.slice(5)]);
  await key(mod+'+z');await align();assert.deepEqual(await order(),ordered);
  await h(0).hover({position:{x:18,y:19}});await page.keyboard.down('Shift');
  await page.mouse.wheel(0,-120);await align();
  assert.deepEqual(await order(),[1,0,2,3,...initial.slice(4)]);
  await page.mouse.wheel(0,-120);await page.keyboard.up('Shift');await align();
  assert.deepEqual(await order(),[0,2,1,3,...initial.slice(4)]);
  await key(mod+'+z');await key(mod+'+z');await align();assert.deepEqual(await order(),ordered);
  console.log('PASS block drop, Esc cancel, undo/redo, arrows and two Shift-wheel notches stay on same sources');
  const home=async(i,rows=1)=>{
    await h(i).evaluate((el,n)=>{
      const header=document.querySelector('.track-header-list'),scroll=document.querySelector('.arrangement-scroll');
      scroll.scrollTop=header.scrollTop+el.getBoundingClientRect().top-header.getBoundingClientRect().top-n*52;
    },rows);await settle();
  };
  await home(8,2);await click(8);await click(6,[mod]);
  const blocked=await revision();
  await drag(6,7,{blocked:true});assert.equal(await revision(),blocked);
  assert.deepEqual(await order(),ordered);
  await click(10);await click(8,[mod]);await home(8,1);
  await drag(10,11);assert.deepEqual(await order(),[...ordered.slice(0,8),9,11,8,10,...ordered.slice(12)]);
  await key(mod+'+z');await align();assert.deepEqual(await order(),ordered);
  console.log('PASS mixed levels reject as one, same-folder children move together then one undo');
  const saved=await snapshot();
  assert.deepEqual(saved.parsed.tracks.map(t=>t.id),['t1','t3','t0','t2',...p.tracks.slice(4).map(t=>t.id)]);
  for (const k of ['arrangementTrackGroups','regions','patterns','tempos','timeSignatures','cycle'])assert.deepEqual(saved.parsed[k],p[k],k);
  page=await reopen(saved.file);
  assert.deepEqual(await order(),ordered);await align();
  console.log('PASS 24 tracks, 26 regions, order saved/reopened; content and mix unchanged');
  await verifyExports(exportFile,expected);
});
