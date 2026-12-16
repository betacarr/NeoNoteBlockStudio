import assert from 'node:assert/strict';
import { desktop,makeProject,mod,note } from './core-edit-harness.mjs';

const p=makeProject(24);
p.arrangementTrackGroups=[{id:'group',name:'Never selected',trackIds:['t16','t17'],collapsed:true}];
for (const i of [16,17]) {p.tracks[i].locked=true;p.tracks[i].muted=true;}
p.patterns[0].notes=[note('lead',960,60)];
p.patterns[1].notes=[note('second',960,63)];
p.patterns[16].notes=[note('hidden',600,50)];
p.patterns[17].notes=[note('shadow',1200,63)];
Object.assign(p.regions[16],{start:480,offset:120,length:3360});
p.patterns[16].midiEvents=[{id:'cc64',tick:600,order:0,event:{type:'controller',channel:13,deltaTime:0,controllerType:64,value:127}}];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,settle,snapshot,reopen,windowSize,exportFile})=>{
  const initial=(await snapshot()).parsed, wire=await exportFile('mid');
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const before=await revision();
  const dialog=()=>page.getByRole('dialog',{name:'音符事件表'});
  const click=async name=>{await dialog().getByRole('button',{name,exact:true}).click();await settle();};
  const choose=async(i,modifiers=[])=>page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:18,y:18}});
  await choose(0);await choose(1,[mod]);await key(mod+'+Enter');
  await page.locator('.piano-viewport canvas').focus();await windowSize(1050,720);
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'音符事件表…',exact:true}).click();await settle();
  for (const [index,expected] of [
    [0,/动态 MIDI.*Voice 16.*通道 1.*CC64.*127.*tick 960/],
    [1,/MIDI 63.*tick 1200.*Voice 1」.*Voice 17」.*通道 2.*收音 tick 1320/],
  ]) {
    await dialog().getByRole('option').and(page.locator('.event-row')).nth(index).click();await click('时间微调…');
    await dialog().getByLabel('起音 tick').fill('120');await settle();
    await dialog().getByRole('alert').waitFor();assert.match(await dialog().getByRole('alert').innerText(),expected);
    assert.ok(await dialog().getByRole('button',{name:'应用时间'}).isDisabled());
    assert.ok(await dialog().evaluate(el=>[el,...el.querySelectorAll('.modal-body,[role=alert]')].every(x=>x.scrollWidth<=x.clientWidth+1)));
    if(process.env.NEONBS_BLOCK_QA)await dialog().screenshot({path:process.env.NEONBS_BLOCK_QA+index+'.png'});
    await click('返回事件表');
  }
  await key('Escape');await dialog().waitFor({state:'hidden'});assert.equal(await revision(),before);
  const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(initial));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  assert.deepEqual((await exportFile('mid')).wireTracks,wire.wireTracks);
  console.log('PASS both hidden folded/locked tracks identified: CC64 on effective channel 1 at 960, same-pitch channel 2 overlap 1200–1320. Zero writes, NBSX + all exported MIDI events unchanged.');
});
