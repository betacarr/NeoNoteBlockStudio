import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, seconds } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
const n=(id,tick,midi,velocity)=>({...note(id,tick,midi),velocity});
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.tracks[23].locked=true;
p.regions[0].length=2*q;
p.patterns[0].notes=[
  n('first',0,60,.02),n('soft',q/2,61,.44),n('third',q,60,.5),n('high',q,66,.93),n('between',1.5*q,62,.6),
];
p.regions.push({...p.regions[0],id:'r24',patternId:'p24',start:2*q,length:3*q,offset:120});
p.patterns.push({...p.patterns[0],id:'p24',notes:[
  n('low',120,60,.62),n('inner',q+120,60,.76),n('last',2*q+120,60,.44),n('trimmed',0,72,.3),
]});
p.regions[1].length=p.patterns[1].length=5*q;
p.patterns[1].notes=[n('f',0,60,.66),n('g',1.5*q,60,.64),n('h',3*q,60,.9),n('i',4*q,62,.28)];
const expected=[
  [0,0,60,.35],[0,q/2,61,.52],[0,q,60,.55],[0,q,66,.72],[0,1.5*q,62,.60],
  [0,2*q,60,.61],[0,3*q,60,.68],[0,4*q,60,.52],
  [1,0,60,.63],[1,1.5*q,60,.62],[1,3*q,60,.72],[1,4*q,62,.44],
  ...Array.from({length:22},(_,i)=>[i+2,q,56+i,i===21?.8:.7]),
];
const sort=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
const strip=({modifiedAt,...rest})=>rest;
const normalize=project=>{
  const result=structuredClone(strip(project));
  result.patterns.forEach(p=>p.notes.forEach(n=>{n.velocity=Math.round(n.velocity*1e8)/1e8;}));
  return result;
};
const near=(a,b,eps=.00001)=>assert.ok(Math.abs(a-b)<eps,a+' not close to '+b);
const secondsAt=tick=>Math.min(2,tick/q)*.5+Math.max(0,tick/q-2)*.4;
await desktop(p,async({page,key,menu,snapshot,reopen,settle,exportFile})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符整形'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const click=async name=>{await button(name).click(); await settle();};
  const field=name=>dialog().getByLabel(name,{exact:true});
  const open=async()=>{
    await page.locator('.piano-viewport canvas').focus(); await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await dialog().waitFor();await click('力度动态');
  };
  const first=(await snapshot()).parsed;
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:16}});
  await key(mod+'+a');await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  await open();
  const fieldSet=async(name,value)=>{await field('力度'+name).fill(value);await settle();};
  const apply=()=>button('应用动态');
  assert.ok(await apply().isDisabled());
  await fieldSet('动态比例','0');await fieldSet('中心','81');
  assert.match(await dialog().innerText(),/输出 81%/);
  await click('取消');await dialog().waitFor({state:'hidden'});
  assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  await open();
  await fieldSet('动态比例','');
  assert.ok(await apply().isDisabled());
  await fieldSet('动态比例','50');await fieldSet('中心','60');
  await fieldSet('上限','72');await fieldSet('下限','80');
  assert.ok(await apply().isDisabled());assert.match(await dialog().innerText(),/下限须在/);
  await fieldSet('下限','35');
  assert.match(await dialog().innerText(),/输出 35% – 72%/);
  assert.match(await dialog().innerText(),/3 个音符触及力度边界/);
  assert.match(await dialog().innerText(),/将调整 32 个音符/);
  const chart=dialog().getByRole('img',{name:'力度动态映射'});
  await chart.waitFor();
  assert.ok(await chart.locator('circle').count()<=101);
  assert.ok(await dialog().evaluate(e=>[e,...e.querySelectorAll('label, button, .modal-body,.shape-inputs,.shape-nav')].every(el=>el.scrollWidth<=el.clientWidth+1)));
  if(process.env.NEONBS_DYNAMICS_QA) await dialog().screenshot({path:process.env.NEONBS_DYNAMICS_QA});
  await click('应用动态');await dialog().waitFor({state:'hidden'});
  const shaped=(await snapshot()).parsed;
  const target=structuredClone(first);
  for(const [track,tick,midi,velocity] of expected) {
    const r=target.regions.find(r=>r.trackId==='t'+track && r.start<=tick && tick<r.start+r.length);
    const pat=target.patterns.find(p=>p.id===r.patternId);
    pat.notes.find(n=>n.tick===tick-r.start+r.offset && n.midi===midi).velocity=velocity;
  }
  assert.deepEqual(normalize(shaped),normalize(target));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(shaped));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(shaped));
  console.log('PASS fixed/cancel, bypass and invalid limits, 32 changed notes, 3 limited, locked clip and crop protected; one undo/redo, NBSX reopened');
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  assert.deepEqual(sort(midi.notes.map(n=>[n.name,n.tick,n.midi,n.on,n.velocity])),
    sort(expected.flatMap(([track,tick,midi,vel])=>[
      ['Voice '+track,tick,midi,true,Math.round(vel*127)],['Voice '+track,tick+240,midi,false,0],
    ])));
  assert.deepEqual(sort(nbs.notes.map(n=>[n.tick,n.midi,n.velocity,n.instrument])),
    sort(expected.map(([,tick,midi,vel])=>[tick/120,midi,Math.round(vel*100),0])));
  for(const [,tick] of expected) {
    near(seconds(tick,midi.tempos),secondsAt(tick));
    near(seconds(tick/120,nbs.tempos,1/nbs.rate),secondsAt(tick));
  }
  console.log('PASS MIDI on/off and NBS v5 velocities and absolute times; 34 attacks at 120/150 BPM');
});
