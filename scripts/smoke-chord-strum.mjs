import assert from 'node:assert/strict';
import { desktop,makeProject,note,mod,seconds,verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
const chord=(name,tick,keys)=>keys.map((pitch,i)=>note(name+i,tick,pitch));
const A=[55,59,62,67], B=[53,57,60,64,64], C=[52,55,59,62,67,71], D=[59,62,66], E=[58,62,65];
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
const tempos=[[0,.5/q],[2*q,.4/q]];
p.regions[0].length=2*q;
p.patterns[0].notes=[...chord('A',0,A),note('mute-a',720,49,24),...chord('B',q,B)];
p.regions.push({...p.regions[0],id:'r24',patternId:'p24',start:2*q,offset:120});
p.patterns.push({...p.patterns[0],id:'p24',notes:[
  note('cropped',0,72),...chord('C',120,C),note('mute-b',840,49,24),...chord('D',q+120,D),
]});
p.patterns[1].notes=chord('E',q*2,E);
p.tracks[9].midiChannel=9;p.patterns[9].notes=chord('kit',0,[36,38,42]);
p.tracks[23].locked=true;p.patterns[23].notes=chord('lock',0,[60,64,67]);
const strip=({modifiedAt,...rest})=>rest;
const sorted=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
const rank={A:[0,1,2,3],B:[3,2,1,0,0],C:[0,1,2,3,4,5],D:[2,1,0],E:[0,1,2]};
const expected=(original,step)=>{
  const updated=structuredClone(original);
  for (const pt of updated.patterns) for (const n of pt.notes) if (rank[n.id[0]]) n.tick+=step*rank[n.id[0]][+n.id[1]];
  return updated;
};
const rows=(data)=>data.regions.flatMap(r=>data.patterns.find(t=>t.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset && n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:n.tick-r.offset+r.start,midi:n.midi,duration:n.duration})));
await desktop(p,async({page,key,menu,snapshot,reopen,settle,exportFile})=>{
  const dialog=()=>page.getByRole('dialog',{name:'音符整形'});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const click=async name=>{await button(name).click();await settle();};
  const choose=async(name,option)=>{await dialog().getByLabel(name,{exact:true}).selectOption(option);await settle();};
  const open=async()=>{
    await page.locator('.piano-viewport canvas').focus();await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await dialog().waitFor();await click('和弦扫弦');
    assert.match(await dialog().innerText(),/共 5 个和弦/);
    assert.match(await dialog().innerText(),/将调整 15 个音符/);
  };
  const base=(await snapshot()).parsed;
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:16}});
  await key(mod+'+a');await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  await open();
  await click('下一和弦');
  assert.match(await dialog().innerText(),/示例 2\/5/);
  await click('上一和弦');
  if(process.env.NEONBS_STRUM_QA) await dialog().screenshot({path:process.env.NEONBS_STRUM_QA});
  await choose('扫弦尾音','end');
  assert.equal(await button('应用扫弦').isDisabled(),true);
  assert.match(await dialog().innerText(),/超过原时值/);
  await choose('扫弦尾音','duration');await choose('分弦间隔','ticks');
  await dialog().getByLabel('自定间隔 tick').fill('1000');await settle();
  assert.equal(await button('应用扫弦').isDisabled(),true);
  await dialog().getByLabel('自定间隔 tick').fill('12');await settle();
  assert.match(await dialog().innerText(),/8 格\/拍有 15 对同格，12 格\/拍有 15 对同格/);
  await choose('扫弦方向','down');await key('Escape');
  assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  console.log('PASS directions, holds and invalid ticks, NBS fine-tick collision warning, cancel without mutation');
  await open();await click('应用扫弦');
  const saved=await snapshot();
  assert.deepEqual(strip(saved.parsed),strip(expected(base,120)));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(saved.parsed));
  const expected8=rows(expected(base,120));
  await verifyExports(exportFile,expected8,tempos);
  console.log('PASS 24 tracks, 5 strums / 15 delayed notes; preserved mutes, GM10, locked, cropped, unison and one undo/redo');
  await menu('undo');await open();await choose('分弦间隔','12');
  assert.match(await dialog().innerText(),/最长展开 400 tick/);
  await click('应用扫弦');
  const second=await snapshot();
  assert.deepEqual(strip(second.parsed),strip(expected(base,80)));
  page=await reopen(second.file);
  assert.deepEqual(strip((await snapshot()).parsed),strip(second.parsed));
  const expected12=rows(expected(base,80));
  const nbs=await exportFile('nbs','bpm-5'),midi=await exportFile('mid');
  assert.equal(nbs.rate,24);
  assert.deepEqual(sorted(nbs.notes.map(n=>[n.tick,n.midi,n.velocity])),sorted(expected12.map(n=>[n.tick/80,n.midi,80])));
  assert.deepEqual(sorted(midi.notes.map(n=>[n.name,n.tick,n.on,n.midi,n.velocity])),sorted(expected12.flatMap(n=>[
    ['Voice '+n.track,n.tick,true,n.midi,102],['Voice '+n.track,n.tick+n.duration,false,n.midi,0],
  ])));
  for(const n of expected12) {
    const target=seconds(n.tick,tempos);
    assert.ok(Math.abs(seconds(n.tick,midi.tempos)-target)<.00002);
    assert.ok(Math.abs(seconds(n.tick/80,nbs.tempos,1/nbs.rate)-target)<.00002);
  }
  console.log('PASS fresh NBSX reopen; independently decoded '+expected12.length+' attacks at 12 cells/beat and full MIDI note-ons/releases, 120 → 150 BPM');
});
