import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, seconds } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
p.tracks.forEach((t,i)=>{t.midiChannel=i%7;});
p.tempos.push({tick:4*q,bpm:150});
p.arrangementTrackGroups=[{id:'group',name:'Open',trackIds:['t0','t2'],collapsed:false},
  {id:'held',name:'Folded',trackIds:['t8','t9'],collapsed:true}];
p.regions[0].offset=240;p.patterns[0].length+=240;
p.patterns[0].notes=[note('a',240,60),note('b',240,68),note('c',q+240,55),note('d',q+240,70)];
p.patterns[1].notes=[note('e',0,62),note('f',0,76)];
p.patterns.push({id:'extra',name:'Extra',length:4*q,notes:[note('g',q,57),note('h',q,67)]});
p.regions.push({id:'last',trackId:'t0',patternId:'extra',start:4*q,offset:0,length:4*q,loop:false});
p.tracks[3].locked=true;
for(const i of [3,8,9]) p.patterns[i].notes.push(note('held'+i,q,77));
const selected=['b','d','f','h'];
const strip=({modifiedAt,...rest})=>rest;
const ordered=v=>v.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
function sequence(p) {
  const rows=p.regions.flatMap(r=>p.patterns.find(t=>t.id===r.patternId).notes.map(n=>
    [n.tick+r.start-r.offset,n.midi,n.duration,n.velocity]));
  return ordered(rows);
}
const before=sequence(p);
await desktop(p,async({page,key,settle,menu,snapshot,exportFile,reopen})=>{
  const dialog=()=>page.getByRole('dialog',{name:'所选音符分轨',exact:true});
  const field=label=>dialog().getByLabel(label,{exact:true});
  const option=async(label,value)=>{await field(label).selectOption(value);await settle();};
  const text=()=>dialog().innerText();
  const click=async name=>{await dialog().getByRole('button',{name,exact:true}).click();await settle();};
  const edit=async label=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:label+'…',exact:true}).click();await settle();
  };
  const roll=()=>page.locator('.piano-viewport canvas');
  const open=async()=>{await roll().focus();await edit('所选音符分轨');await dialog().waitFor();};
  const rev=async()=>Number(await page.locator('.studio').getAttribute('data-revision'));
  const initial=(await snapshot()).parsed, start=await rev();
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:13,y:13}});
  await key(mod+'+a');await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();await roll().focus();
  await edit('按条件选择音符');
  assert.match(await page.getByRole('dialog').innerText(),/匹配 4 个音符 · 3 个片段/);
  await page.getByRole('button',{name:'应用选择'}).click();await settle();
  await open();assert.match(await text(),/4 个音符 → 2 条新轨/);assert.match(await text(),/3 个独立片段/);
  assert.match(await text(),/保留原片段/);await option('分轨依据','key');
  assert.match(await text(),/4 个音符 → 4 条新轨/);
  await key('Escape');assert.equal(await rev(),start);
  await open();await option('分轨操作','copy');assert.match(await text(),/同时发声/);
  await field('分轨名称').fill('Doubles');await click('复制到新轨');
  const doubled=(await snapshot()).parsed;
  assert.deepEqual(doubled.patterns.slice(0,25),initial.patterns);
  assert.deepEqual(doubled.tracks.slice(24).map(t=>t.midiChannel),[7,8]);
  assert.equal(sequence(doubled).length,before.length+4);
  assert.equal(await rev(),start+1);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  console.log('PASS 24 tracks: extreme-note filter → voice/key grouping → cancel, copy to unused channels, one undo including original selection');
  await open();await field('分轨名称').fill('Melody');await settle();
  if(process.env.NEONBS_VOICE_QA)await dialog().screenshot({path:process.env.NEONBS_VOICE_QA});
  await click('分离到新轨');
  const moved=(await snapshot()).parsed;
  assert.equal(moved.tracks.length,26);assert.equal(moved.regions.length,28);
  assert.deepEqual(moved.regions.slice(0,25),initial.regions);
  assert.deepEqual(moved.tracks.slice(0,24),initial.tracks);
  assert.deepEqual(moved.patterns.slice(0,25),initial.patterns.map(p=>({...p,notes:p.notes.filter(n=>!selected.includes(n.id))})));
  assert.deepEqual(moved.arrangementTrackGroups[0].trackIds,['t0',moved.tracks[24].id,'t2']);
  assert.deepEqual(moved.arrangementTrackGroups[1],p.arrangementTrackGroups[1]);
  assert.deepEqual(sequence(moved),before);
  assert.deepEqual(moved.patterns.slice(25).flatMap(p=>p.notes.map(n=>n.id)).sort(),selected);
  assert.deepEqual(moved.tempos,p.tempos);
  await roll().focus();await key('ArrowUp');
  const shifted=(await snapshot()).parsed;
  assert.deepEqual(shifted.patterns.slice(0,25),moved.patterns.slice(0,25));
  assert.deepEqual(shifted.patterns.slice(25),moved.patterns.slice(25).map(t=>({...t,notes:t.notes.map(n=>({...n,midi:n.midi+1}))})));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(moved));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await menu('redo');const after=await snapshot();
  assert.deepEqual(strip(after.parsed),strip(moved));
  page=await reopen(after.file);assert.deepEqual(strip((await snapshot()).parsed),strip(moved));
  console.log('PASS separation, independent transpose of new regions, single-step undo/redo, exact original notes/offsets/groups and fresh NBSX reopen');
  const m=await exportFile('mid'),n=await exportFile('nbs');
  assert.deepEqual(ordered(m.notes.map(x=>[x.tick,x.midi,x.on,x.velocity])),ordered(before.flatMap(([t,key,d])=>[[t,key,true,102],[t+d,key,false,0]])));
  assert.deepEqual(ordered(n.notes.map(x=>[x.tick,x.midi,x.velocity])),ordered(before.map(([t,key])=>[t/120,key,80])));
  for(const [tick] of before){
    const expected=tick<=4*q ? tick*.5/q : 2+(tick-4*q)*.4/q;
    assert.ok(Math.abs(seconds(tick,m.tempos)-expected)<.00001);
    assert.ok(Math.abs(seconds(tick/120,n.tempos,1/n.rate)-expected)<.00001);
  }
  console.log('PASS '+before.length+' independent MIDI on/off + NBS v5 attacks across 120 → 150 BPM; no dropped or duplicate notes');
});
