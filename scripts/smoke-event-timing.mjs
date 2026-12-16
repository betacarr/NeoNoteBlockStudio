import assert from 'node:assert/strict';
import { desktop,makeProject,mod,note,seconds } from './core-edit-harness.mjs';

const p=makeProject(24),q=p.ppq;
p.tempos.push({tick:1440,bpm:60});
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'group',name:'Elsewhere',trackIds:['t16','t17'],collapsed:true}];
p.patterns[0].notes=[note('lead',q,60,480),note('lead-b',2*q,64,240)];
Object.assign(p.regions[1],{start:q/2,offset:120,length:3.5*q,name:'Answer'});
p.patterns[1].notes=[note('cropped',0,70,60),note('reply',600,62,240),note('reply-b',1560,65,480)];
const strip=({modifiedAt,...rest})=>rest;
const time=tick=>Math.min(tick,1440)/1920+Math.max(0,tick-1440)/960;
await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,windowSize})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符事件表'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const input=name=>dialog().getByLabel(name,{exact:true});
  const click=async name=>{await button(name).click();await settle();};
  const fill=async(name,value)=>{await input(name).fill(value);await settle();};
  const initial=(await snapshot()).parsed;
  const choose=async(i,modifiers=[])=>page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:18,y:18}});
  await choose(0);await choose(1,[mod]);await key(mod+'+Enter');await page.locator('.piano-viewport canvas').waitFor();
  await windowSize(1100,735);await page.locator('.piano-viewport canvas').focus();
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'音符事件表…',exact:true}).click();
  await click('全选结果');await click('时间微调…');
  assert.ok(await button('应用时间').isDisabled());
  await fill('起音 tick','-481');assert.match(await dialog().getByRole('alert').innerText(),/边界/);
  await fill('起音 tick','-120');await fill('时值 tick','-240');
  assert.match(await dialog().getByRole('alert').innerText(),/时值/);
  await click('返回事件表');assert.match(await dialog().innerText(),/已选 4/);
  await click('时间微调…');await fill('起音 tick','-240');
  await input('起音方式').selectOption('absolute');await settle();
  assert.equal(await input('起音 tick').inputValue(),'720');
  await input('已核对事件时间').check();
  assert.ok(await button('应用时间').isEnabled());
  await input('时值方式').selectOption('set');await fill('时值 tick','360');
  assert.ok(!await input('已核对事件时间').isChecked());assert.ok(await button('应用时间').isDisabled());
  assert.match(await dialog().innerText(),/960 → 720/);
  assert.match(await dialog().innerText(),/1920 → 1680/);
  await input('已核对事件时间').check();await settle();
  assert.ok(await dialog().evaluate(el=>[el,...el.querySelectorAll('button,.event-time-fields,.modal-body,.event-time-rows')].every(x=>x.scrollWidth<=x.clientWidth+1)));
  if(process.env.NEONBS_EVENT_TIME_QA) await dialog().screenshot({path:process.env.NEONBS_EVENT_TIME_QA});
  await click('应用时间');await dialog().waitFor({state:'hidden'});
  const target=structuredClone(initial);
  for(const i of [0,1]) for(const n of target.patterns[i].notes) if(n.id!=='cropped') {
    n.tick-=240;n.duration=360;
  }
  assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(target));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(target));
  console.log('PASS 24-track Event List time edits: invalid group rejected, back preserves four rows, new first 720, consent reset, undo/redo and reopen');
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  assert.equal(midi.notes.filter(n=>n.on).length,26);assert.equal(nbs.notes.length,26);
  for(const [i,at,m] of [[0,720,60],[0,1680,64],[1,720,62],[1,1680,65]]) {
    const events=midi.notes.filter(n=>n.name==='Voice '+i && n.midi===m);
    assert.deepEqual(events.map(x=>[x.tick,x.on,x.velocity]),[[at,true,102],[at+360,false,0]]);
    assert.equal(nbs.notes.filter(n=>n.midi===m && n.tick===at/120 && n.velocity===80).length,1);
    assert.ok(Math.abs(seconds(at,midi.tempos)-time(at))<.00001);
    assert.ok(Math.abs(seconds(at/120,nbs.tempos,1/nbs.rate)-time(at))<.00001);
  }
  console.log('PASS MIDI note-on/off and NBS readback: 26 attacks, all four exact in seconds at 120 → 60 BPM');
});
