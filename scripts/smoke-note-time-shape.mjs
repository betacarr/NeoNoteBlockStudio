import assert from 'node:assert/strict';
import {desktop,makeProject,mod,note,seconds} from './core-edit-harness.mjs';

const p=makeProject(24),q=p.ppq;
p.tempos.push({tick:1440,bpm:60});
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'group',name:'Elsewhere',trackIds:['t16','t17'],collapsed:true}];
p.patterns[0].notes=[note('a',q,60,480),note('b',q,67,480),note('c',2*q,61,480),note('d',3*q,64,480)];
Object.assign(p.regions[1],{start:q/2,offset:120,length:3.5*q});
p.patterns[1].notes=[note('cropped',0,70,60),note('e',600,62,480),note('f',1560,65,480),note('g',2520,68,480)];
const expected=[
  [0,q,60],[0,q,67],[0,1440,61],[0,1920,64],[1,q,62],[1,1440,65],[1,1920,68],
  ...p.tracks.slice(2).map((_,i)=>[i+2,q,56+i]),
];
const sorted=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
const strip=({modifiedAt,...rest})=>rest;
const time=tick=>Math.min(tick,1440)/1920+Math.max(0,tick-1440)/960;
await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,windowSize})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符整形'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const click=async name=>{await button(name).click();await settle();};
  const scale=()=>dialog().getByLabel('时长比例',{exact:true});
  const agreement=()=>dialog().getByRole('checkbox',{name:/已核对时间变换/});
  const open=async()=>{
    await page.locator('.piano-viewport canvas').focus();await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await click('时值');await click('时间缩放');
  };
  const initial=(await snapshot()).parsed;
  const choose=async(i,modifiers=[])=>page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:18,y:18}});
  await choose(0);await choose(1,[mod]);await key(mod+'+Enter');await page.locator('.piano-viewport canvas').waitFor();
  await windowSize(1100,735);await open();
  assert.match(await dialog().innerText(),/2 个片段 · 7 个音符/);
  assert.ok(await button('应用缩放').isDisabled());
  await click('半速');assert.match(await dialog().innerText(),/边界/);assert.ok(await button('应用缩放').isDisabled());
  await scale().fill('33.33');assert.match(await dialog().innerText(),/一位小数/);assert.ok(await button('应用缩放').isDisabled());
  await click('双速');assert.equal(await scale().inputValue(),'50');
  assert.match(await dialog().innerText(),/选区跨度 2.250 → 1.000 秒/);
  await agreement().check();
  await dialog().getByLabel('收音方式').selectOption('keep');
  assert.ok(!await agreement().isChecked());assert.ok(await button('应用缩放').isDisabled());
  assert.match(await dialog().innerText(),/将调整 4 个音符/);
  await click('取消');await dialog().waitFor({state:'hidden'});
  assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await open();await click('双速');await agreement().check();await settle();
  assert.match(await dialog().innerText(),/将调整 7 个音符/);
  assert.ok(await dialog().evaluate(el=>[el,...el.querySelectorAll('button, .modal-body, .duration-tabs, .shape-inputs')].every(e=>e.scrollWidth<=e.clientWidth+1)));
  if(process.env.NEONBS_TIME_QA)await dialog().screenshot({path:process.env.NEONBS_TIME_QA});
  await click('应用缩放');await dialog().waitFor({state:'hidden'});
  const target=structuredClone(initial);
  for (const [i,at,midi] of expected.slice(0,7)) {
    const r=target.regions[i];
    Object.assign(target.patterns[i].notes.find(n=>n.midi===midi),{tick:at-r.start+r.offset,duration:240});
  }
  assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(target));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  console.log('PASS timestamp/crop/lock/hidden protected; double-speed across two source offsets; cancel, one undo, redo and reopen');
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  assert.deepEqual(sorted(midi.notes.map(n=>[n.name,n.tick,n.midi,n.on,n.velocity])),
    sorted(expected.flatMap(([track,tick,key])=>[['Voice '+track,tick,key,true,102],['Voice '+track,tick+240,key,false,0]])));
  assert.deepEqual(sorted(nbs.notes.map(n=>[n.tick,n.midi,n.velocity,n.instrument])),sorted(expected.map(([,tick,key])=>[tick/120,key,80,0])));
  for(const [,tick] of expected) {
    assert.ok(Math.abs(seconds(tick,midi.tempos)-time(tick))<.00001);
    assert.ok(Math.abs(seconds(tick/120,nbs.tempos,1/nbs.rate)-time(tick))<.00001);
  }
  console.log('PASS binary MIDI on/off + NBS onsets and absolute seconds, 29 attacks in a 24-track project with 120/60 BPM');
});
