import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos.push({tick:2*q,bpm:150});p.timeSignatures.push({tick:2*q,numerator:5,denominator:8});
p.arrangementTrackGroups=[{id:'folder',name:'Hidden',collapsed:true,trackIds:['t15','t16','t17']}];
p.tracks[16].locked=true;p.tracks[16].midiChannel=0;
p.patterns[16].notes=[note('unseen',840,61,240)];
for (const i of [0,1,2]) p.patterns[i].notes=[note('held'+i,0,61+i,1500),note('again'+i,q,61+i,240)];
p.patterns[0].midiEvents=[0,2*q].map((tick,i)=>({id:'cc'+i,tick,order:i,
  event:{type:'controller',channel:0,deltaTime:0,controllerType:64,value:i?0:127}}));
const strip=({modifiedAt,...rest})=>rest;
const expected=structuredClone(p);
for (const i of [0,1,2]) expected.patterns[i].notes[0].duration=q-125;
const events=expected.regions.flatMap(r=>expected.patterns.find(pt=>pt.id===r.patternId).notes
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));
await desktop(p,async({page,key,menu,snapshot,reopen,settle,windowSize,exportFile})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符整形'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const click=async name=>{await button(name).click();await settle();};
  const open=async()=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await dialog().waitFor();await click('修剪同音重叠');
  };
  const gap=async value=>{await dialog().getByLabel('间隔 tick').fill(String(value));await settle();};
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const checkbox=()=>dialog().getByRole('checkbox',{name:'已核对同音修剪提示'});
  const base=(await snapshot()).parsed,rev=await revision();
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:16}});
  await key(mod+'+a');await key(mod+'+Enter');
  const roll=page.locator('.piano-viewport canvas');
  await roll.waitFor();await roll.focus();await key(mod+'+a');await windowSize(1050,720);await open();
  assert.match(await dialog().innerText(),/通道 1 · MIDI 61 · tick 840/);
  assert.ok(await button('应用修剪').isDisabled());
  await gap(120);assert.match(await dialog().innerText(),/顺序不明/);
  assert.ok(await button('应用修剪').isDisabled());await key('Escape');
  assert.equal(await revision(),rev);assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  console.log('PASS folded locked same-channel note outside the roll blocked all three edits at overlap and unknown-order seam');
  await roll.focus();await key(mod+'+a');await open();await gap(121);
  assert.match(await dialog().innerText(),/踏板/);
  assert.ok(await button('应用修剪').isDisabled());
  await checkbox().check();assert.ok(await button('应用修剪').isEnabled());
  await gap(125);assert.ok(!await checkbox().isChecked());assert.ok(await button('应用修剪').isDisabled());
  await checkbox().check();
  assert.match(await dialog().innerText(),/将调整 3 个音符/);
  assert.equal(await dialog().evaluate(el=>[el,...el.querySelectorAll('.modal-body')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
  await click('应用修剪');await dialog().waitFor({state:'hidden'});
  const changed=await snapshot();
  assert.deepEqual(strip(changed.parsed),strip({...base,patterns:expected.patterns}));
  assert.equal(Number(await revision()),Number(rev)+1);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  page=await reopen(changed.file);assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  console.log('PASS checked pedal + invalidated ack after gap change, 24 tracks preserved including hidden note; undo/redo/reopen');
  await verifyExports(exportFile,events,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[2*q,5,8]]);
});
