import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos.push({tick:2*q,bpm:150});p.timeSignatures.push({tick:2*q,numerator:5,denominator:8});
p.arrangementTrackGroups=[{id:'folder',name:'Hidden',collapsed:true,trackIds:['t15','t16','t17']}];
p.tracks[16].locked=true;p.tracks[16].midiChannel=0;
p.patterns[0].notes=[note('bass',0,61,240),note('chord',120,65,360)];
p.patterns[1].notes=[note('other',120,62,240)];
for(const [i,points] of [[0,[60,840]],[1,[0,720]]]) {
  p.patterns[i].midiEvents=points.map((tick,j)=>({id:'cc'+i+'-'+j,tick,order:i*2+j,
    event:{type:'controller',channel:i,deltaTime:0,controllerType:64,value:j?0:127}}));
}
const cc=(id,tick,num,value,order)=>({id,tick,order,event:{type:'controller',channel:0,deltaTime:0,controllerType:num,value}});
p.patterns[0].midiEvents.push(cc('other-cc',0,1,78,9),cc('unused-on',1440,64,127,10),cc('unused-off',1560,64,0,11));
const expected=structuredClone(p);
expected.patterns[0].midiEvents=expected.patterns[0].midiEvents.slice(2);
expected.patterns[1].midiEvents=[];
expected.patterns[0].notes[0].duration=840;expected.patterns[0].notes[1].duration=720;expected.patterns[1].notes[0].duration=600;
const controls=wire=>wire.wireTracks.flatMap(track=>{
  let at=0;
  return track.flatMap(e=>{at+=e.deltaTime;return e.type==='controller' ? [[at,e.channel,e.controllerType,e.value]] : [];});
});
const strip=({modifiedAt,...rest})=>rest;
const events=expected.regions.flatMap((r,i)=>expected.patterns[i].notes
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
  assert.match(await dialog().innerText(),/延长 3 个音符，并移除 4 条对应 CC64/);
  assert.ok(await button('踏板转时值').isDisabled());
  const check=()=>dialog().getByRole('checkbox',{name:'确认移除对应的踏板消息'});
  await check().check();
  assert.ok(await button('踏板转时值').isEnabled());
  await click('收音与连奏');await click('延音踏板');
  assert.ok(!await check().isChecked());assert.ok(await button('踏板转时值').isDisabled());
  await key('Escape');await settle();
  assert.equal(await rev(),revision);
  assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  assert.deepEqual(controls(before),[[0,0,1,78],[60,0,64,127],[840,0,64,0],[1440,0,64,127],[1560,0,64,0],[0,1,64,127],[720,1,64,0]]);
  console.log('PASS actual duration tab, pedal confirmation reset on tab change, cancellation writes nothing');
  await roll.focus();await key(mod+'+a');await open();await check().check();
  assert.equal(await dialog().evaluate(el=>[el,...el.querySelectorAll('.modal-body')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
  await click('踏板转时值');await dialog().waitFor({state:'hidden'});
  const changed=await snapshot();
  assert.deepEqual(strip(changed.parsed),strip({...base,patterns:expected.patterns}));
  assert.equal(Number(await rev()),Number(revision)+1);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  page=await reopen(changed.file);assert.deepEqual(strip((await snapshot()).parsed),strip(changed.parsed));
  const {midi}=await verifyExports(exportFile,events,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[2*q,5,8]]);
  assert.deepEqual(controls(midi),[[0,0,1,78],[1440,0,64,127],[1560,0,64,0]]);
  console.log('PASS 24 tracks, 3 held notes, 2 relevant pedal pairs only; other CCs and unused pedal survive undo/redo/reopen + SMF');
});
