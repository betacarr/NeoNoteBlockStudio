import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, seconds } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
const n=(id,tick,midi,velocity)=>({...note(id,tick,midi),velocity});
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.tracks[23].locked=true;
p.regions[0].length=2*q;
p.patterns[0].notes=[
  n('first',0,60,.5),n('soft',q/2,61,.44),n('third',q,60,.5),n('high',q,66,.93),n('between',1.5*q,62,.6),
];
p.regions.push({...p.regions[0],id:'r24',patternId:'p24',start:2*q,length:3*q,offset:120});
p.patterns.push({...p.patterns[0],id:'p24',notes:[
  n('low',120,60,.62),n('inner',q+120,60,.77),n('last',2*q+120,60,.44),n('trimmed',0,72,.3),
]});
p.regions[1].length=p.patterns[1].length=5*q;
p.patterns[1].notes=[n('f',0,60,.66),n('g',1.5*q,60,.65),n('h',3*q,60,.9),n('i',4*q,62,.29)];
const expected=[
  [0,0,60,.38],[0,q/2,61,.47],[0,q,60,.57],[0,q,66,1],[0,1.5*q,62,.59],
  [0,2*q,60,.42],[0,3*q,60,.73],[0,4*q,60,.56],
  [1,0,60,.54],[1,1.5*q,60,.64],[1,3*q,60,.86],[1,4*q,62,.41],
  ...Array.from({length:22},(_,i)=>[i+2,q,56+i,i===21?.8:.87]),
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
  const point=()=>field('选择力度控制点'), index=()=>field('控制点起音序号'), delta=()=>field('控制点增减百分点');
  const graph=()=>dialog().getByRole('img',{name:'拖动力度控制点'});
  const count=()=>graph().locator('circle').count();
  const open=async()=>{
    await page.locator('.piano-viewport canvas').focus(); await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await dialog().waitFor();await click('多点力度');
  };
  const first=(await snapshot()).parsed;
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:16}});
  await key(mod+'+a');await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  await open();
  assert.equal(await count(),2);
  assert.ok(await button('应用曲线').isDisabled());
  assert.ok(await index().isDisabled()); assert.ok(await button('移除控制点').isDisabled());
  await click('插入控制点');assert.equal(await index().inputValue(),'4');
  await index().fill('8');await settle();assert.ok(await button('应用曲线').isDisabled());
  await index().fill('3');await delta().fill('100.1'); await settle();
  assert.ok(await button('应用曲线').isDisabled());assert.match(await dialog().getByRole('alert').innerText(),/100/);
  await delta().fill('14.5'); await settle();assert.ok(await button('应用曲线').isEnabled());
  const anchor=await graph().locator('circle.picked').boundingBox(), size=await graph().boundingBox();
  await page.mouse.move(anchor.x+anchor.width/2,anchor.y+anchor.height/2);
  await page.mouse.down();await page.mouse.move(size.x+size.width/2,anchor.y+anchor.height/2,{steps:5});
  await page.mouse.up();await settle();
  assert.equal(await index().inputValue(),'5');assert.equal(await delta().inputValue(),'14.5');
  await click('移除控制点');assert.equal(await count(),2);assert.ok(await button('应用曲线').isDisabled());
  await delta().fill('-18.1');await click('重置力度曲线');assert.ok(await button('应用曲线').isDisabled());
  await click('插入控制点'); await delta().fill('19');await key('Escape');
  assert.deepEqual(strip((await snapshot()).parsed),strip(first));
  console.log('PASS add/remove/reset, fixed endpoints, range rejection and cancel leave the 24-track project intact');
  await open();
  const rect=await graph().boundingBox();
  const mouse=async(tick,amount,steps=1)=>page.mouse.move(rect.x+rect.width*(10+400*tick/(4*q))/420,
      rect.y+rect.height*(88-78*amount)/176,{steps});
  await mouse(q,.2);await page.mouse.down();await mouse(2*q,-.19,6);await page.mouse.up();await settle();
  assert.equal(await count(),3);assert.equal(await index().inputValue(),'5');
  await delta().fill('-20');
  await mouse(q,.2);await page.mouse.down();await page.mouse.up(); await settle();
  assert.equal(await count(),4);assert.equal(await index().inputValue(),'3');
  await index().fill('2');await index().press('ArrowUp');await settle();assert.equal(await index().inputValue(),'3');
  await delta().fill('18');
  await point().selectOption('0');await delta().fill('-12');
  await point().selectOption('3');await delta().fill('12');await point().selectOption('1');await settle();
  assert.match(await dialog().innerText(),/1 个起音位置触及力度边界/);
  assert.match(await dialog().innerText(),/将调整 33 个音符/);
  assert.ok(await dialog().evaluate(e=>[e,...e.querySelectorAll('label, button, .modal-body,.contour-fields,.velocity-contour')].every(el=>el.scrollWidth<=el.clientWidth+1)));
  if(process.env.NEONBS_CONTOUR_QA) await dialog().screenshot({path:process.env.NEONBS_CONTOUR_QA});
  await click('应用曲线');await dialog().waitFor({state:'hidden'});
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
  console.log('PASS real pointer drag, keyboard and numeric input; four points, 33 notes, locked clip and crop protected; one undo/redo, NBSX reopened');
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
