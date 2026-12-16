import assert from 'node:assert/strict';
import {desktop,makeProject,mod,note,verifyExports} from './core-edit-harness.mjs';

const p=makeProject(24),q=p.ppq;
p.tempos.push({tick:7680,bpm:150});
p.cycle={start:240,end:1920,enabled:false};
p.tracks[3].locked=true;
p.arrangementTrackGroups=[{id:'g',name:'Hidden shadow',trackIds:['t16','t17'],collapsed:true}];
Object.assign(p.regions[0],{offset:480,length:15360});
Object.assign(p.regions[1],{start:240,length:15360});
Object.assign(p.patterns[0],{length:15840,notes:[note('before',120,56),note('a',1440,60),note('top-a',1440,72)]});
Object.assign(p.patterns[1],{length:15360,notes:[note('b',960,64),note('top-b',960,74)]});
p.patterns[16].length=p.regions[16].length=7680;
p.patterns[16].notes=[note('collision',4320,72)];
const expected=[
  ...p.tracks.flatMap((_,i)=>i<2?[]:i===16?[{track:16,tick:4320,midi:72}]:[{track:i,tick:q,midi:54+i%24}]),
  {track:0,tick:q,midi:60},{track:1,tick:q+240,midi:64},
  ...[0,3840,7680].flatMap(d=>[{track:0,tick:q+d,midi:72},{track:1,tick:q+240+d,midi:74}])
];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,button,windowSize})=>{
  const roll=()=>page.locator('.piano-viewport canvas');
  const edit=async name=>{
    await roll().focus();
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name,exact:true}).click();await settle();
  };
  const initial=(await snapshot()).parsed;
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:18,y:18}});
  await key(mod+'+a');await key(mod+'+Enter');await roll().waitFor();
  await button('显示全部音符').click();
  await edit('按条件选择音符…');
  const filter=page.getByRole('dialog',{name:'按条件选择音符'});
  assert.match(await filter.innerText(),/匹配 2 个音符 · 2 个片段/);
  await filter.getByRole('button',{name:'应用选择',exact:true}).click();await settle();
  await windowSize(1090,725);
  const revision=()=>page.locator('.studio').getAttribute('data-revision'),before=await revision();
  await edit('多次重复音符…');
  const dialog=page.getByRole('dialog',{name:'多次重复音符'});
  const count=dialog.getByLabel('新增份数'),range=dialog.getByLabel('重复间距');
  const apply=dialog.getByRole('button',{name:'重复音符',exact:true});
  await count.fill('4');assert.match(await dialog.innerText(),/右边界/);assert.ok(await apply.isDisabled());
  await count.fill('2');await range.selectOption('ticks');await dialog.getByLabel('间距 (tick)').fill('240');
  assert.match(await dialog.innerText(),/至少覆盖选区的 480 tick/);assert.ok(await apply.isDisabled());
  await range.selectOption('cycle');assert.match(await dialog.innerText(),/每份间隔 1680 tick/);
  await apply.click();await settle();
  assert.match(await dialog.innerText(),/同通道同音重叠.*MIDI 72.*tick 4320/);
  assert.equal(await revision(),before);
  await range.selectOption('bars');
  assert.match(await dialog.innerText(),/新增 4 个音符/);assert.match(await dialog.innerText(),/每份间隔 3840 tick/);
  await apply.click();await settle();
  if (await dialog.isVisible()) assert.fail(await dialog.innerText());
  const applied=await snapshot();
  const compare=structuredClone(initial);
  for(const i of [0,1]) {
    const notes=applied.parsed.patterns[i].notes;
    const top=compare.patterns[i].notes.at(-1);
    for(const [index,d] of [3840,7680].entries()) {
      const id=notes.at(-2+index).id;
      compare.patterns[i].notes.push({...top,id,tick:top.tick+d});
    }
  }
  assert.deepEqual(strip(applied.parsed),strip(compare));
  console.log('PASS folded-lane conflict rejected without changes; two original clips retained independent offsets and time map');
  await edit('切换所选音符静音');
  const probe=(await snapshot()).parsed;
  assert.deepEqual(probe.patterns.flatMap(pt=>pt.notes.filter(n=>n.muted).map(n=>n.tick)),[9120,8640]);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(compare));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(compare));
  page=await reopen(applied.file);
  assert.deepEqual(strip((await snapshot()).parsed),strip(compare));
  await verifyExports(exportFile,expected,[[0,.5/q],[7680,.4/q]]);
  console.log('PASS last copy only selected, linked edits untouched; 24 tracks, undo/redo, reopen');
});
