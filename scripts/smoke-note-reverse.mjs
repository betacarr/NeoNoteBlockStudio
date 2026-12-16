import assert from 'node:assert/strict';
import {desktop,makeProject,mod,note,seconds} from './core-edit-harness.mjs';

const p=makeProject(24),q=p.ppq;
p.tempos.push({tick:1440,bpm:60});
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'group',name:'Elsewhere',trackIds:['t16','t17'],collapsed:true}];
p.patterns[0].notes=[note('a',q,60,480),note('b',q,67,240),note('c',2*q,61,480),note('d',3*q,64,480)];
Object.assign(p.regions[1],{start:q/2,offset:120,length:3.5*q});
p.patterns[1].notes=[note('cropped',0,70,60),note('e',600,62,480),note('f',1560,65,480),note('g',2520,68,480)];
const expected=[
  [0,2880,60],[0,3120,67],[0,1920,61],[0,960,64],[1,2880,62],[1,1920,65],[1,960,68],
  ...p.tracks.slice(2).map((_,i)=>[i+2,q,56+i]),
];
const sorted=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
const strip=({modifiedAt,...rest})=>rest;
const time=tick=>Math.min(tick,1440)/1920+Math.max(0,tick-1440)/960;
await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,windowSize})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符整形'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const click=async name=>{await button(name).click();await settle();};
  const mode=()=>dialog().getByLabel('反转方式',{exact:true});
  const agreement=()=>dialog().getByRole('checkbox',{name:/已核对时间变换/});
  const open=async()=>{
    await page.locator('.piano-viewport canvas').focus();await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await click('时值');await click('音序反转');
  };
  const initial=(await snapshot()).parsed;
  const choose=async(i,modifiers=[])=>page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:18,y:18}});
  await choose(0);await choose(1,[mod]);await key(mod+'+Enter');await page.locator('.piano-viewport canvas').waitFor();
  await windowSize(1100,735);await open();
  assert.match(await dialog().innerText(),/2 个片段 · 7 个音符/);
  assert.equal(await mode().inputValue(),'starts');
  assert.match(await dialog().innerText(),/将调整 5 个音符/);
  assert.ok(await button('应用反转').isDisabled());
  await agreement().check();await click('应用反转');await dialog().waitFor({state:'hidden'});
  const grouped=(await snapshot()).parsed;
  assert.deepEqual(grouped.patterns[0].notes.map(n=>[n.tick,n.duration]),[[2880,480],[2880,240],[1920,480],[960,480]]);
  assert.deepEqual(grouped.patterns[1].notes.map(n=>n.tick),[0,2520,1560,600]);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await open();await agreement().check();await mode().selectOption('spans');await settle();
  assert.ok(!await agreement().isChecked());assert.ok(await button('应用反转').isDisabled());
  assert.match(await dialog().innerText(),/拆开 1 处同时起音/);
  await agreement().check();await settle();
  assert.ok(await dialog().evaluate(el=>[el,...el.querySelectorAll('button,.duration-tabs,.modal-body,.shape-inputs')].every(e=>e.scrollWidth<=e.clientWidth+1)));
  if(process.env.NEONBS_REVERSE_QA)await dialog().screenshot({path:process.env.NEONBS_REVERSE_QA});
  await click('应用反转');await dialog().waitFor({state:'hidden'});
  const target=structuredClone(initial);
  for (const [i,at,midi] of expected.slice(0,7)) {
    const r=target.regions[i];
    Object.assign(target.patterns[i].notes.find(n=>n.midi===midi),{tick:at-r.start+r.offset});
  }
  assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(target));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  console.log('PASS timestamp/crop/lock/hidden protected; chord-safe starts vs whole interval reversal across two offsets; consent, one undo, redo and reopen');
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  assert.deepEqual(sorted(midi.notes.map(n=>[n.name,n.tick,n.midi,n.on,n.velocity])),
    sorted(expected.flatMap(([track,tick,key])=>[['Voice '+track,tick,key,true,102],['Voice '+track,tick+(track>=2 || key===67?240:480),key,false,0]])));
  assert.deepEqual(sorted(nbs.notes.map(n=>[n.tick,n.midi,n.velocity,n.instrument])),sorted(expected.map(([,tick,key])=>[tick/120,key,80,0])));
  for(const [,tick] of expected) {
    assert.ok(Math.abs(seconds(tick,midi.tempos)-time(tick))<.00001);
    assert.ok(Math.abs(seconds(tick/120,nbs.tempos,1/nbs.rate)-time(tick))<.00001);
  }
  console.log('PASS binary MIDI on/off + NBS onsets and absolute seconds, 29 attacks in a 24-track project with 120/60 BPM');
});
