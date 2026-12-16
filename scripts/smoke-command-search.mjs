import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note } from './core-edit-harness.mjs';

const p=makeProject(24), q=p.ppq;
for (const i of [0,1]) {
  p.patterns[i].notes=[note('low'+i,q,56+i),note('top'+i,q,63+i),note('single'+i,2*q,58+i)];
}
p.tracks[4].locked=true;
p.arrangementTrackGroups=[{id:'group',name:'Hidden',trackIds:['t16','t17'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,snapshot,settle,reopen,windowSize,exportFile})=>{
  const initial=(await snapshot()).parsed;
  const palette=()=>page.getByRole('dialog',{name:'命令面板'});
  const input=()=>palette().getByLabel('搜索命令');
  const active=()=>palette().getByRole('option',{selected:true});
  const open=async(query='')=>{
    await key(mod+'+Shift+p'); await input().waitFor();
    assert.ok(await input().evaluate(el=>el===document.activeElement));
    if(query) await input().fill(query);
  };
  const choose=async(i,modifiers=[])=>page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:18,y:18}});
  const roll=async()=>page.locator('.piano-viewport canvas').focus();
  await windowSize(1100,735);
  await choose(0);
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  const menuItem=page.getByRole('menuitem',{name:'命令面板…',exact:true});
  assert.match(await menuItem.innerText(),/(Cmd|Ctrl)\+Shift\+P/);
  await menuItem.click();await input().waitFor();
  await input().fill('连奏');
  assert.ok(await active().isDisabled());
  assert.match(await palette().getByRole('status').innerText(),/钢琴卷帘/);
  await key('Enter');assert.ok(await input().isVisible());
  await input().fill('删除');assert.ok(await palette().getByRole('option').count()>=2);
  assert.equal(await active().count(),0);await key('Enter');assert.ok(await input().isVisible());
  assert.match(await palette().getByRole('status').innerText(),/删除的对象/);
  await input().fill('不存在的开发指令');
  await key('Enter');assert.equal(await palette().getByRole('option').count(),0);
  await input().fill('');await key('Enter');assert.equal(await active().count(),0);
  await key('ArrowUp');
  assert.equal(await active().getAttribute('id'),await input().getAttribute('aria-activedescendant'));
  assert.ok(await active().evaluate(el=>el.getBoundingClientRect().bottom<=el.parentElement.getBoundingClientRect().bottom+1));
  await key('ArrowDown');
  assert.equal(await active().innerText(),await palette().getByRole('option').first().innerText());
  await key('PageDown');assert.ok(await active().evaluate(el=>el.parentElement.scrollTop>0));
  await input().fill('Agent');await key('Space');assert.equal(await input().inputValue(),'Agent ');
  await input().fill('设置');await key('Enter');
  await page.getByRole('button',{name:'Agent 与音源'}).waitFor();await key('Escape');
  await choose(0);await choose(1,[mod]);await key(mod+'+Enter');await roll();
  // No editable note selection yet: Enter cannot leap from a disabled first
  // result (edit CC64) to an enabled inspector on the next row.
  await open('ＣＣ６４');
  assert.ok(await active().isDisabled());
  assert.match(await active().innerText(),/延音踏板/);
  await key('Enter');assert.ok(await input().isVisible());
  await key('ArrowDown');assert.match(await active().innerText(),/音符事件表/);
  await key('Enter');await page.getByLabel('搜索音符事件').waitFor();await key('Escape');
  await roll();await key(mod+'+a');
  await open('音符整形');
  assert.equal(await palette().getByRole('option').count(),13);
  if(process.env.NEONBS_PALETTE_QA) {await settle();await palette().screenshot({path:process.env.NEONBS_PALETTE_QA});}
  await input().fill('逆行');
  await input().dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true});
  assert.ok(await input().isVisible());
  await key('Enter');
  const shape=()=>page.getByRole('dialog',{name:'音符整形'});
  assert.equal(await shape().getByRole('button',{name:'音序反转',exact:true}).getAttribute('aria-pressed'),'true');
  await key('Escape');
  await roll();await menu('note-shape');
  assert.equal(await shape().getByRole('button',{name:'力度渐变',exact:true}).getAttribute('aria-pressed'),'true');
  await key('Escape');
  for(const [term,tab] of [
    ['多点力度','多点力度'],['扩展','力度动态'],['修尾','修剪同音重叠'],['吉他','和弦扫弦'],['调式','音高量化'],
    ['legato','收音与连奏'],['split 音符','音符切分'],['glue','同音粘合'],['延音踏板','延音踏板'],['时间缩放','时间缩放'],
  ]) {
    await roll();await open(term);
    await palette().getByRole('option').filter({hasText:tab}).click();
    assert.equal(await shape().getByRole('button',{name:tab,exact:true}).getAttribute('aria-pressed'),'true',term);
    await key('Escape');
  }
  for(const [term,kind] of [
    ['最低音','lowest'],['同音高','pitch'],['同小节位置','position'],['力度范围','range'],['超音域','block-range'],
    ['时值范围','duration'],['零力度','mute-state'],['找重','duplicates'],['长尾','long-tail'],['最高音','highest'],
  ]) {
    await roll();await open(term);await key('Enter');
    assert.equal(await page.getByLabel('音符条件').inputValue(),kind,term);
    if(kind!=='highest') await key('Escape');
  }
  const filter=page.getByRole('dialog',{name:'按条件选择音符'});
  assert.match(await filter.innerText(),/匹配 2 个音符 · 2 个片段/);
  await filter.getByRole('button',{name:'应用选择'}).click();await filter.waitFor({state:'hidden'});
  assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await roll();await key('ArrowUp');
  const target=structuredClone(initial);
  for(const i of [0,1]) target.patterns[i].notes.find(n=>n.id==='top'+i).midi++;
  assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await menu('redo');const saved=await snapshot();page=await reopen(saved.file);
  assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  assert.equal(midi.notes.filter(n=>n.on).length,28);assert.equal(nbs.notes.length,28);
  for(const i of [0,1]) assert.deepEqual(midi.notes.filter(n=>n.on&&n.name==='Voice '+i&&n.tick===q).map(n=>n.midi).sort(),[56+i,64+i]);
  console.log('PASS search keyboard, disabled, IME, 12 shape + 10 filter pages; 24-track MIDI selection survives 22 round trips, edit/undo/reopen and 28 MIDI/NBS attacks');
});
