import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
p.tempos.push({tick:1440,bpm:150});
p.timeSignatures.push({tick:1800,numerator:5,denominator:8});
p.cycle={start:120,end:3480,enabled:false};
p.arrangementTrackGroups=[{id:'held',name:'Folded',trackIds:['t8','t9'],collapsed:true}];
p.patterns[0]={id:'p0',name:'Intro',length:960,notes:[note('a',0,60,160),note('b',360,62,200),note('c',840,64,360)]};
Object.assign(p.regions[0],{offset:360,length:1680,loop:true,chords:[{name:'C',start:0,end:1080},{name:'D',start:1080,end:2160}]});
for(const i of [3,8])Object.assign(p.regions[i],{patternId:'p0',length:960});
p.tracks[3].locked=true;
p.patterns[1].notes=[note('double-1',1680,65,180)];
p.regions[1].length=2880;
p.patterns.push({id:'p24',name:'After',length:960,notes:[note('after',120,70,900)]},
  {id:'p25',name:'Unison',length:1920,notes:[note('double-2',240,65,360)]});
p.regions.push({id:'r24',trackId:'t0',patternId:'p24',start:2160,offset:0,length:960,loop:false},
  {id:'r25',trackId:'t1',patternId:'p25',start:1440,offset:0,length:1920,loop:false});
const expected=[
  ...[0,960].map(tick=>({track:0,tick,midi:62,duration:200})),
  ...[480,1440].map(tick=>({track:0,tick,midi:64,duration:360})),
  ...[600,1560].map(tick=>({track:0,tick,midi:60,duration:160})),
  {track:0,tick:2280,midi:70,duration:900},
  ...[180,360].map(duration=>({track:1,tick:1680,midi:65,duration})),
  ...[3,8].flatMap(track=>[{track,tick:0,midi:60,duration:160},{track,tick:360,midi:62,duration:200},{track,tick:840,midi:64,duration:360}]),
  ...p.tracks.flatMap((_,i)=>[0,1,3,8].includes(i) ? [] : [{track:i,tick:q,midi:54+i%24}]),
];
const strip=({modifiedAt,...rest})=>rest;
const source=(doc,id)=>doc.patterns.find(pt=>pt.id===doc.regions.find(r=>r.id===id).patternId);
await desktop(p,async({page,key,menu,settle,snapshot,exportFile,reopen})=>{
  const dialog=()=>page.getByRole('dialog',{name:'按轨合并片段',exact:true});
  const show=async()=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'按轨合并片段…',exact:true}).click();
    await dialog().waitFor();await settle();
  };
  const submit=()=>dialog().getByRole('button',{name:'按轨合并',exact:true});
  const choose=async(i,modifiers=[])=>{
    await page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:12,y:16}});
    await settle();
  };
  const selected=()=>page.locator('.region.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.regionId).sort());
  const start=(await snapshot()).parsed;
  const beforeMidi=await exportFile('mid');
  const atZero=beforeMidi.wireTracks[1].filter(e=>e.type==='noteOn'||e.type==='programChange').slice(0,2);
  assert.deepEqual(atZero.map(e=>[e.type,e.deltaTime,e.noteNumber??e.programNumber]),[['noteOn',0,62],['programChange',0,0]]);

  const rev=async()=>Number(await page.locator('.studio').getAttribute('data-revision'));
  const rev0=await rev();
  await choose(0);await choose(2,[mod]);await show();
  assert.match(await dialog().innerText(),/不同轨道不会混/);assert.ok(await submit().isDisabled());
  await key('Escape');assert.equal(await rev(),rev0);
  await choose(24,[mod]);await choose(1,[mod]);await choose(25,[mod]);
  const before=await selected();assert.deepEqual(before,['r0','r1','r2','r24','r25']);
  await show();
  const summary=await dialog().innerText();
  assert.match(summary,/4 个片段 → 2 个片段 · 9 次起音/);
  assert.match(summary,/480 tick · 1 个片段重叠 · 3 个音符跨过/);
  assert.match(summary,/其余 1 条轨道/);
  assert.ok(await submit().isDisabled());
  if(process.env.NEONBS_JOIN_QA)await dialog().screenshot({path:process.env.NEONBS_JOIN_QA});
  await key('Escape');
  assert.equal(await rev(),rev0);assert.deepEqual(await selected(),before);
  assert.deepEqual(strip((await snapshot()).parsed),strip(start));
  console.log('PASS two unrelated lanes refused, crop disclosure, cancel and original selection preserved');
  await show();
  await dialog().getByRole('checkbox',{name:'仅保留片段范围内的起音与和弦'}).check();
  assert.ok(await submit().isEnabled());await submit().click();await settle();
  assert.equal(await dialog().count(),0,'dialog still open '+(await dialog().allInnerTexts()).join(' '));
  assert.equal(await rev(),rev0+1);assert.deepEqual(await selected(),['r0','r1']);
  const joined=(await snapshot()).parsed;
  assert.deepEqual(joined.regions.slice(2),start.regions.slice(2,24));
  assert.equal(joined.regions[0].offset,360);assert.equal(joined.regions[0].loop,false);
  assert.equal(joined.regions[0].length,3120);assert.equal(joined.regions[1].length,3360);
  assert.deepEqual(joined.regions[0].chords,[{name:'C',start:360,end:1080},{name:'D',start:1080,end:2040}]);
  for(const k of ['tracks','tempos','timeSignatures','cycle','arrangementTrackGroups'])assert.deepEqual(joined[k],start[k],k);
  assert.deepEqual(source(joined,'r0').notes.map(n=>n.tick-360),[0,480,600,960,1440,1560,2280]);
  assert.deepEqual(source(joined,'r1').notes.map(n=>[n.tick,n.midi,n.duration]),[[1680,65,180],[1680,65,360]]);
  for(const id of ['r2','r3','r8'])assert.deepEqual(source(joined,id),source(start,id));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(start));assert.deepEqual(await selected(),before);
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(joined));
  console.log('PASS 24 tracks, 26 → 24 regions, 480-tick gap, two simultaneous unisons, three tails, shared folded and locked aliases, single undo/redo');
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(joined));
  const afterMidi=await exportFile('mid');
  assert.deepEqual(afterMidi.wireTracks,beforeMidi.wireTracks,'raw MIDI program/note order or release changed');
  console.log('PASS independent SMF event order readback, including first cropped note before same-tick Program Change');
  await verifyExports(exportFile,expected,[[0,.5/q],[1440,.4/q]],[[0,4,4],[1800,5,8]]);
  console.log('PASS fresh NBSX reopen and independent MIDI/NBS export readback, 4/4 → 5/8 and 120 → 150 BPM');
});
