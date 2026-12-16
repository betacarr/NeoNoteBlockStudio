import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos.push({tick:2*q,bpm:150});
p.timeSignatures.push({tick:2*q,numerator:5,denominator:8});
p.cycle={start:q,end:3*q,enabled:false};
Object.assign(p.regions[0],{offset:q/2,length:7*q/2});
p.patterns[0].notes=[
  note('crop',0,60,2*q),note('crop-alt',0,60,2*q),
  note('original',q/2,60,q), note('extra',q/2,60,q), note('extra2',q/2,60,q),
  note('overlap',3*q/2,60,q+120),note('next',5*q/2,60,q/2),
  note('short',3*q,60,1),
];
p.patterns[1].notes=[note('other-voice',0,60,q),note('orig2',2*q,70),note('extra3',2*q,70)];
p.arrangementTrackGroups=[{id:'folder',name:'Hidden',collapsed:true,trackIds:['t8','t9','t10']}];
p.tracks[3].locked=true;p.regions[4].loop=true;p.regions[7].patternId='p6';p.regions[10].patternId='p5';
for(const i of [3,4,5,6,8,9]) p.patterns[i].notes.push(note('protected'+i,q,54+i));
const strip=({modifiedAt,...rest})=>rest;
const expected=structuredClone(p);
for(const pt of expected.patterns) for(const n of pt.notes) if(['extra','extra2','extra3'].includes(n.id)) n.midi++;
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
  await filter('long-tail');assert.match(await text(),/匹配 1 个音符 · 1 个片段/);
  await choose('音符时间范围','inside');assert.match(await text(),/选中 0 → 1/);
  await click('应用选择');await filter('duration');
  assert.match(await text(),/匹配 1 个音符/);
  await dialog().getByLabel('最短时值',{exact:true}).fill('100');await settle();
  assert.match(await text(),/非负整数/);
  assert.equal(await dialog().getByRole('button',{name:'应用选择'}).isDisabled(),true);
  await click('仅零时值');assert.match(await text(),/没有匹配项，原选区保持不变/);
  assert.equal(await dialog().evaluate(el=>[el,...el.querySelectorAll('.modal-body')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
  await click('恢复筛选前选区');await filter('duplicates');
  assert.match(await text(),/匹配 3 个音符 · 2 个片段/);assert.match(await text(),/选中 0 → 3/);
  await choose('音符时间范围','inside');assert.match(await text(),/匹配 1 个音符 · 1 个片段/);
  await choose('音符时间范围','all');await choose('筛选范围','primary');
  assert.match(await text(),/匹配 2 个音符 · 1 个片段/);
  await choose('筛选范围','roll');await click('应用选择');
  console.log('PASS overlap vs touching, duration bounds + restore, exact extras; time, primary and roll scopes');
  assert.equal(await rev(),revision);assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await roll().focus();await key('ArrowUp');const changed=await snapshot();
  assert.deepEqual(strip(changed.parsed),strip({...base,patterns:expected.patterns}));
  assert.equal(Number(await rev()),Number(revision)+1);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  page=await reopen(changed.file);assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  console.log('PASS 24 tracks: only 3 exact extras transposed, layered and protected attacks unchanged, undo/redo, reopen');
  await verifyExports(exportFile,events,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[2*q,5,8]]);
});
