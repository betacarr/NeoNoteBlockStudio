import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos.push({tick:2*q,bpm:150});
p.timeSignatures.push({tick:2*q,numerator:5,denominator:8});
p.cycle={start:q,end:3*q,enabled:false};
for(const [i,pt] of p.patterns.entries()) pt.notes=[note('n'+i,[3,4,5,6,7,8,9,10].includes(i)?2*q:0,54+i)];
Object.assign(p.regions[0],{offset:q/2,length:7*q/2});
p.patterns[0].notes=[
  note('cropped',0,63,2*q), note('pre',q/2,60,q), note('left',q,63,q),
  note('both',5*q/4,72,5*q/2), note('inside',3*q/2,67,2*q), note('trigger',7*q/4,55,120),
  note('right',13*q/4,65,q/2), note('after',7*q/2,64),
];
p.patterns[1].notes=[note('second',2*q,70),note('after2',3*q,58)];
p.arrangementTrackGroups=[{id:'folder',name:'Hidden',collapsed:true,trackIds:['t8','t9','t10']}];
p.tracks[3].locked=true;p.regions[4].loop=true;p.regions[7].patternId='p6';p.regions[10].patternId='p5';
const strip=({modifiedAt,...rest})=>rest;
const expected=structuredClone(p);
for(const pt of expected.patterns) for(const n of pt.notes) if(['inside','trigger','second'].includes(n.id)) n.midi++;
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
  const select=async(time)=>{await choose('音符条件','any');await choose('音符时间范围',time);};
  const base=(await snapshot()).parsed,revision=await rev();
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:18,y:18}});
  await key(mod+'+a');await key(mod+'+Enter');await roll().waitFor();await roll().focus();
  await key('Shift+l');await open();assert.match(await text(),/选中 0 →/);await key('Escape');
  await menu('settings');await button('操作与快捷键').click();
  await page.getByLabel('快捷键基础预设').selectOption('logic');await button('应用快捷键').click();
  await settle();await key('Escape');await settle();
  await roll().focus();await key('Shift+l');await key('Shift+l');
  await open();assert.match(await text(),/选中 4 →/);assert.match(await text(),/循环已关闭/);
  await click('恢复筛选前选区');await open();assert.match(await text(),/选中 0 →/);await key('Escape');
  await edit('选中循环区内起音');await windowSize(1050,720);
  await open();await select('left');await choose('选区操作','add');
  assert.match(await text(),/匹配 2 个音符 · 1 个片段/);assert.match(await text(),/选中 4 → 6/);
  await click('应用选择');await open();assert.match(await text(),/选中 6 →/);await click('恢复筛选前选区');
  console.log('PASS Logic Shift+L only, disabled but stored locators, no-op repeat, menu and restore without edit history');
  await open();await select('overlap');assert.match(await text(),/匹配 6 个音符 · 2 个片段/);
  await choose('音符时间范围','contained');assert.match(await text(),/匹配 3 个音符/);
  await choose('音符时间范围','inside');await choose('音符条件','range');
  await dialog().getByLabel('最低音高',{exact:true}).fill('127');await settle();
  assert.match(await text(),/没有匹配项，原选区保持不变/);
  assert.equal(await dialog().getByRole('button',{name:'应用选择'}).isDisabled(),true);
  await dialog().getByLabel('最低音高',{exact:true}).fill('67');await settle();
  assert.match(await text(),/匹配 2 个音符 · 2 个片段/);
  assert.equal(await dialog().evaluate(el=>[el,...el.querySelectorAll('.modal-body')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
  await select('right');await choose('筛选范围','selection');await choose('选区操作','subtract');
  assert.match(await text(),/匹配 1 个音符/);assert.match(await text(),/选中 4 → 3/);
  await click('应用选择');assert.equal(await rev(),revision);assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await roll().focus();await key('ArrowUp');const changed=await snapshot();
  assert.deepEqual(strip(changed.parsed),strip({...base,patterns:expected.patterns}));
  assert.equal(Number(await rev()),Number(revision)+1);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  page=await reopen(changed.file);assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  console.log('PASS 1050px composition, empty matches, intersection and subtract: exact 3 notes transposed; aliases, loop, fold, locks and locators preserved');
  await verifyExports(exportFile,events,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[2*q,5,8]]);
});
