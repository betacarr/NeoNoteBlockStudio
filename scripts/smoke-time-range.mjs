// Exercise the real Edit menu, confirmation dialog, session history, NBSX and both export paths.
import assert from 'node:assert/strict';
import { desktop, makeProject, note, seconds, verifyExports } from './core-edit-harness.mjs';

const p = makeProject(), q = 960;
p.cycle = {start:4*q,end:8*q,enabled:true};
p.tempos = [{tick:0,bpm:120},{tick:6*q,bpm:90},{tick:8*q,bpm:150}];
p.markers = [{id:'m1',tick:7*q,name:'inside'},{id:'m2',tick:8*q,name:'edge'}];
p.sections = [{id:'s1',start:4*q,length:4*q,name:'Chorus'},{id:'s2',start:12*q,length:4*q,name:'Bridge'}];
p.chordTrack = [{start:4*q,end:8*q,name:'Song',chords:[{name:'Em',start:4*q,end:6*q},{name:'D',start:6*q,end:8*q}]}];
p.arrangementTrackGroups = [{id:'g0',name:'Folded',collapsed:true,trackIds:['t22','t23']}];
p.patterns.forEach((pat,i) => {
  p.regions[i].length = pat.length = 16*q;
  pat.notes = [5,7,8,13].map(b => note(i+'-'+b,b*q,54+i));
});
const strip = ({modifiedAt,...rest}) => rest;
const uniform = (a,b) => assert.deepEqual(strip(a),strip(b));
await desktop(p,async ({page,settle,key,menu,button,snapshot,exportFile,reopen}) => {
  const dialog = () => page.getByRole('dialog',{name:'编排循环区段'});
  const preview = () => page.getByTestId('time-range-preview');
  const choose = async name => { await dialog().getByRole('button',{name,exact:true}).click(); await settle(); };
  const open = async () => {
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'编排循环区段…',exact:true}).click();
    await dialog().waitFor(); await settle();
  };
  const atBar = async number => {
    await page.getByLabel('插入位置').selectOption('bar');
    await page.getByLabel('原时间轴小节').fill(String(number)); await settle();
  };
  const clean = (await snapshot()).parsed;
  await open();
  assert.equal(await preview().getAttribute('data-target'),String(8*q));
  await choose('移动区段'); await atBar(2);
  assert.ok(await button('确认移动区段').isDisabled());
  assert.match(await dialog().getByRole('alert').innerText(),/范围之外/);
  await key('Escape'); uniform((await snapshot()).parsed,clean);
  console.log('PASS no-op destination blocked, Escape leaves project intact');
  for (const [action,at,cycle,attacks] of [
    ['插入空白',4,12,[5,7,8,17]],
    ['移动区段',4,8,[4,9,11,13]],
    ['移动区段',1,0,[1,3,8,13]],
    ['删除并合拢',null,null,[4,9]],
  ]) {
    await open(); await choose(action);
    if(at) await atBar(at);
    await choose('确认'+action);await dialog().waitFor({state:'hidden'});
    const after=(await snapshot()).parsed;
    assert.equal(after.cycle?.start,cycle===null?undefined:cycle*q);
    if(action==='插入空白') assert.equal(after.cycle.enabled,false);
    const heard = after.regions.filter(r=>r.trackId==='t0').flatMap(r=>
      after.patterns.find(p=>p.id===r.patternId).notes.filter(n=>n.tick>=r.offset && n.tick<r.offset+r.length)
        .map(n=>(r.start+n.tick-r.offset)/q)).sort((a,b)=>a-b);
    assert.deepEqual(heard,attacks);
    await menu('undo');uniform((await snapshot()).parsed,clean);
    console.log('PASS',action,at,'bar; one undo restores identities, timing and sections');
  }
  await open();await atBar(4);
  assert.equal(await preview().getAttribute('data-target'),String(12*q));
  assert.match(await preview().innerText(),/120 BPM.*150 BPM/);
  assert.ok(await dialog().evaluate(e=>[e,...e.querySelectorAll('button, input, select, .time-range-preview')].every(el=>el.scrollWidth<=el.clientWidth+1)));
  if(process.env.NEONBS_TIME_QA_PNG) await dialog().screenshot({path:process.env.NEONBS_TIME_QA_PNG});
  await choose('确认复制插入');
  const copy=(await snapshot()).parsed;
  assert.deepEqual(copy.cycle,{start:12*q,end:16*q,enabled:true});
  assert.equal(copy.regions.length,72);
  assert.deepEqual(copy.markers.map(m=>m.tick/q),[7,8,15]);
  assert.deepEqual(copy.sections.map(m=>m.start/q),[4,12,16]);
  assert.deepEqual(copy.chordTrack.map(m=>m.start/q),[4,12]);
  assert.deepEqual(copy.arrangementTrackGroups,clean.arrangementTrackGroups);
  await menu('undo');uniform((await snapshot()).parsed,clean);
  await menu('redo');const redo=await snapshot();uniform(redo.parsed,copy);
  page=await reopen(redo.file);
  uniform((await snapshot()).parsed,copy);
  const tempos=[[0,120],[6,90],[8,150],[12,120],[14,90],[16,150]].map(([b,bpm])=>[b*q,60/bpm/q]);
  const expected=p.tracks.flatMap((_,track)=>[5,7,8,13,15,17].map(b=>({track,midi:54+track,tick:b*q})));
  const {midi,nbs}=await verifyExports(exportFile,expected,tempos);
  assert.deepEqual(midi.tempos.map(([t])=>t/q),[0,6,8,12,14,16]);
  const times=[13,15,17].map(b=>seconds(b*8,nbs.tempos,1/nbs.rate).toFixed(6));
  assert.deepEqual(times,['6.433333','7.600000','8.666667']);
  console.log('PASS 24 tracks / hidden group / 72 regions / tempo seams / exact attack seconds',times.join(', '));
});

const cross=makeProject();cross.cycle={start:q,end:2*q,enabled:true};
cross.patterns[23].notes=[note('long',2*q-1,65,2)];
await desktop(cross,async ({page,menu,key,snapshot})=>{
  const before=(await snapshot()).parsed;await menu('edit-time-range');
  assert.match(await page.getByRole('alert').innerText(),/Voice 23.*跨过/);
  assert.ok(await page.getByRole('button',{name:'确认复制插入'}).isDisabled());
  await key('Escape');uniform((await snapshot()).parsed,before);
  console.log('PASS crossing tail blocks entire edit without mutation');
});
