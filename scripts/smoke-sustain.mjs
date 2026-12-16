import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos.push({tick:2*q,bpm:150});p.timeSignatures.push({tick:2*q,numerator:5,denominator:8});
p.arrangementTrackGroups=[{id:'folder',name:'Hidden',collapsed:true,trackIds:['t15','t16','t17']}];
p.tracks[16].locked=true;p.tracks[16].midiChannel=0;
p.patterns[0].notes=[note('left',0,61,240)];
p.patterns[1].notes=[note('right',120,62,120)];
p.patterns[16].notes=[note('unseen',480,61,120)];
p.tracks[2].midiChannel=14;p.tracks[14].midiChannel=4;
for(const [i,points] of [[0,[120,960]],[1,[0,720]],[2,[840]]]) {
  p.patterns[i].midiEvents=points.map((tick,j)=>({id:'cc'+i+'-'+j,tick,order:i*2+j,
    event:{type:'controller',channel:0,deltaTime:0,controllerType:64,value:j?0:127}}));
}
const strip=({modifiedAt,...rest})=>rest;
const events=p.regions.flatMap((r,i)=>p.patterns[i].notes
  .map(n=>({track:i,tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));
await desktop(p,async({page,key,menu,snapshot,reopen,settle,windowSize,exportFile})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符整形'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const click=async name=>{await button(name).click();await settle();};
  const open=async()=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await dialog().waitFor();await click('时值');await click('延音踏板');
  };
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  const base=(await snapshot()).parsed,revision=await rev();
  const before=await exportFile('mid');
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:16}});
  await key(mod+'+a');await key(mod+'+Enter');
  const roll=page.locator('.piano-viewport canvas');
  await roll.waitFor();await roll.focus();await key(mod+'+a');await windowSize(1050,720);await open();
  const text=await dialog().innerText();
  assert.match(text,/5 条 CC64 · 3 段踩踏影响选区 · 延音 3 个/);
  assert.match(text,/还影响 1 个未选音符/);
  assert.match(text,/1 个选中音符之后没有松踏板事件/);
  assert.match(text,/同键重触.*通道 1 · MIDI 61 .*tick 480/);
  assert.ok(await button('踏板转时值').isDisabled());
  assert.equal(await dialog().getByRole('checkbox',{name:'确认移除对应的踏板消息'}).count(),0);
  assert.match(text,/240 → 960/);assert.match(text,/240 → 720/);assert.match(text,/1200 → 未松开/);
  assert.equal(await dialog().evaluate(el=>[el,...el.querySelectorAll('.modal-body')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
  await key('Escape');await settle();
  assert.equal(await rev(),revision);assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  const saved=await snapshot();
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  console.log('PASS 24 tracks, 3 CC64 spans including same-key reattack in folded locked track and unclosed hold; 1050px UI, Esc no write');
  const {midi}=await verifyExports(exportFile,events,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[2*q,5,8]]);
  assert.deepEqual(midi.wireTracks,before.wireTracks);
  console.log('PASS fresh NBSX reopened; all MIDI wire events including pedal unchanged');
});
