// Launches only a temporary profile. Help examples must never fire an edit.
import assert from 'node:assert/strict';
import { desktop,makeProject,mod,note } from './core-edit-harness.mjs';

const p=makeProject(24);
for (const i of [0,1]) p.patterns[i].notes.push(note('top'+i,p.ppq,65+i));
p.patterns[3].notes[0].midi=82; // Keep the live out-of-range warning reachable.
const strip=({modifiedAt,...rest})=>rest;

await desktop(p,async({page,menu,key,snapshot,reopen,exportFile,windowSize})=>{
  const original=(await snapshot()).parsed;
  const help=()=>page.getByRole('dialog',{name:'操作与工程提示'});
  const guide=()=>help().getByRole('region',{name:'编辑速查'});
  const palette=()=>page.getByRole('dialog',{name:'命令面板'});
  const input=()=>palette().getByLabel('搜索命令');
  const status=()=>palette().getByRole('status');
  const viewHelp=async()=>{
    await page.getByRole('menuitem',{name:'帮助',exact:true}).click();
    await page.getByRole('menuitem',{name:'操作与工程提示',exact:true}).click();
    await guide().waitFor();
    assert.ok(await guide().evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.ok(await help().locator('.diagnostic-list .warning').count()>0);
  };
  const suggest=async(term,expectation)=>{
    await guide().getByRole('button',{name:term,exact:true}).click();
    await input().waitFor();
    assert.equal(await input().inputValue(),term);
    assert.ok(await input().evaluate(el=>document.activeElement===el&&el.selectionStart===0&&el.selectionEnd===el.value.length));
    assert.match(await status().innerText(),expectation,term);
    assert.equal(await page.getByRole('dialog').count(),1);
  };
  const choose=async(i,modifiers=[])=>page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:18,y:18}});
  const roll=async()=>page.locator('.piano-viewport canvas').focus();
  await windowSize(1100,735);await choose(0);await viewHelp();
  const modifier=mod==='Meta'?'Cmd':'Ctrl';
  assert.deepEqual(await guide().locator('kbd').allInnerTexts(),[modifier+'+Shift+P',modifier+'+Alt+T']);
  if(process.env.NEONBS_HELP_QA)await help().screenshot({path:process.env.NEONBS_HELP_QA});
  await suggest('片段合并',/至少两个/);
  assert.ok(await palette().getByRole('option',{selected:true}).isDisabled());
  await key('Enter');assert.ok(await input().isVisible());await key('Escape');
  await viewHelp();await suggest('找轨道',/#24/);
  await key('Enter');await page.getByLabel('查找轨道').waitFor();await key('Escape');
  for(const [term,expectation] of [['段落重排',/隐藏轨/],['回声分层',/NBSX/]]){
    await viewHelp();await suggest(term,expectation);await key('Escape');
  }
  await choose(0);await choose(1,[mod]);await key(mod+'+Enter');await roll();
  await key(mod+'+Shift+p');assert.equal(await input().inputValue(),'');await key('Escape');
  for (const [term,expectation] of [['超音域',/不自动升降/],['找重',/不跨轨/],['事件表',/@960/],['最高音',/各片段.*同刻.*只改选区/]]){
    await roll();await viewHelp();await suggest(term,expectation);
    if(term!=='最高音')await key('Escape');
  }
  await key('Enter');assert.equal(await page.getByLabel('音符条件').inputValue(),'highest');
  assert.match(await page.getByRole('dialog',{name:'按条件选择音符'}).innerText(),/匹配 2 个音符 · 2 个片段/);
  await key('Escape');
  // Apply overrides in this test's profile only. A missing shortcut must
  // show the non-keyboard route, never a stale or hardcoded binding.
  await menu('settings');await page.getByRole('button',{name:'操作与快捷键',exact:true}).click();
  await page.getByLabel('快捷键 command-palette',{exact:true}).fill('Ctrl+Shift+K');
  await page.getByLabel('快捷键 search-track',{exact:true}).fill('');
  await page.getByRole('button',{name:'应用快捷键',exact:true}).click();
  await key('Escape');await roll();await viewHelp();
  assert.deepEqual(await guide().locator('kbd').allInnerTexts(),[modifier+'+Shift+K']);
  assert.match(await guide().innerText(),/轨道 → 搜索并选择轨道/);
  await key('Escape');await roll();await key(mod+'+Shift+k');
  assert.equal(await input().inputValue(),'');await key('Escape');
  const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(original));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(original));
  assert.equal((await exportFile('mid')).notes.filter(n=>n.on).length,26);
  assert.equal((await exportFile('nbs')).notes.length,26);
  console.log('PASS 24 tracks, 8 context searches, keyboard remap/unbound fallback, disabled and two-clip non-writing route, live diagnostics, reopen and 26 MIDI/NBS attacks');
});
