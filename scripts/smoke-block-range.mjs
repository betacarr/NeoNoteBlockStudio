import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos.push({tick:2*q,bpm:150});
p.timeSignatures.push({tick:2*q,numerator:5,denominator:8});
p.cycle={start:q,end:3*q,enabled:false};
Object.assign(p.regions[0],{offset:120,length:4*q-120});
p.patterns[0].notes=[note('cropped',0,79),note('low',120,53),
  note('ok-low',600,54),note('high',q+120,79),note('ok-high',2*q+120,78)];
p.patterns[1].notes=[note('high2',q,79),note('raw',2*q,20)];
p.tracks[2].locked=true;p.regions[3].loop=true;p.regions[5].patternId='p4';p.tracks[6].midiChannel=9;
p.arrangementTrackGroups=[{id:'folder',name:'Hidden',collapsed:true,trackIds:['t8','t9','t10']}];
for(const i of [2,3,4,6,8,9,10]) p.patterns[i].notes[0].midi=79;
const strip=({modifiedAt,...rest})=>rest;
const intermediate=structuredClone(p);intermediate.patterns[1].notes[1].midi=21;
const expected=structuredClone(intermediate);
for(const pt of expected.patterns) for(const n of pt.notes) if(['high','high2'].includes(n.id)) n.midi--;
const events=expected.regions.flatMap(r=>expected.patterns.find(pt=>pt.id===r.patternId).notes
  .filter(n=>r.offset<=n.tick && n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));
await desktop(p,async({page,key,menu,button,snapshot,reopen,settle,windowSize,exportFile})=>{
  const dialog=()=>page.getByRole('dialog',{name:'按条件选择音符'});
  const roll=()=>page.locator('.piano-viewport canvas');
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  const choose=async(label,value)=>{await dialog().getByLabel(label,{exact:true}).selectOption(value);await settle();};
  const edit=async(label)=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:new RegExp('^'+label)}).click();await settle();
  };
  const text=()=>dialog().innerText();
  const open=async()=>{await edit('按条件选择音符');await dialog().waitFor();};
  const click=async name=>{await dialog().getByRole('button',{name,exact:true}).click();await settle();};
  const filter=async kind=>{await open();await choose('音符条件',kind);};
  const base=(await snapshot()).parsed,revision=await rev();
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:18,y:18}});
  await key(mod+'+a');await key(mod+'+Enter');await roll().waitFor();await roll().focus();
  await windowSize(1050,720);
  await filter('block-range');assert.match(await text(),/匹配 4 个音符 · 2 个片段/);
  assert.match(await text(),/偏低 2 · 偏高 2 · NBS 键位越界 1 · 跳过打击乐 1/);
  await choose('音域问题','low');await choose('音符时间范围','inside');assert.match(await text(),/匹配 1 个音符/);
  await choose('筛选范围','primary');assert.match(await text(),/没有匹配项/);
  await choose('筛选范围','roll');await choose('音符时间范围','all');await choose('音域问题','format');
  assert.match(await text(),/匹配 1 个音符/);
  assert.equal(await dialog().evaluate(el=>[el,...el.querySelectorAll('.modal-body')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
  await click('应用选择');assert.equal(await rev(),revision);
  await filter('block-range');await click('恢复筛选前选区');
  await filter('block-range');assert.match(await text(),/选中 0 → 4/);
  await choose('音域问题','format');await click('应用选择');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await roll().focus();await key('ArrowUp');const mid=await snapshot();
  assert.deepEqual(strip(mid.parsed),strip({...base,patterns:intermediate.patterns}));
  console.log('PASS range vs stored NBS key, time and primary scope, restore, only 20→21 raised');
  await filter('block-range');await choose('音域问题','high');
  assert.match(await text(),/匹配 2 个音符 · 2 个片段/);assert.match(await text(),/NBS 键位越界 0/);
  await click('应用选择');await roll().focus();await key('ArrowDown');const changed=await snapshot();
  assert.deepEqual(strip(changed.parsed),strip({...base,patterns:expected.patterns}));
  assert.equal(Number(await rev()),Number(revision)+2);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(mid.parsed));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  page=await reopen(changed.file);assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  console.log('PASS 24 tracks: two high notes lowered; percussion, locked, hidden, aliases and exact limits untouched; undo/redo/reopen');
  await verifyExports(exportFile,events,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[2*q,5,8]]);
});
