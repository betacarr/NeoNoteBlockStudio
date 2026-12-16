import assert from 'node:assert/strict';
import {desktop, makeProject, mod, note, verifyExports} from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq;
const strip=({modifiedAt,...rest})=>rest;
const eventsFor=doc=>doc.regions.flatMap(r=>doc.patterns.find(v=>v.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset&&n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));
for (const [i,pattern] of p.patterns.entries()) pattern.notes=[note('n'+i,q,70+i%7)];
p.patterns[0].notes=[note('center',q,60),note('high',2*q,64),note('higher',3*q,66)];
p.patterns[1].notes=[note('cropped-left',0,60),note('second',q,60),note('second-high',2*q,65),note('cropped-right',3*q,60)];
Object.assign(p.regions[1],{start:2*q,offset:q,length:2*q});
for (const i of [4,6,8,10,19,21]) p.patterns[i].notes[0].midi=60;
p.patterns[2].notes[0].midi=63;p.patterns[3].notes[0].midi=62;
p.patterns[5].notes[0].midi=54;p.patterns[22].notes[0].midi=62;
p.regions[6].loop=true;
p.tracks[7].locked=true;p.regions[7].patternId='p8';
p.regions[9].patternId='p10';p.regions[20].patternId='p19';
p.arrangementTrackGroups=[{id:'folded',name:'Hidden',collapsed:true,trackIds:['t20','t21']}];
await desktop(p,async({page,key,button,menu,settle,snapshot,exportFile,reopen})=>{
  const base=await snapshot();
  const roll=()=>page.locator('.piano-viewport canvas');
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const point=async midi=>roll().evaluate((el,m)=>{
    const r=el.getBoundingClientRect(), d=el.dataset;
    return {x:r.x+12,y:r.y+42+(127.5-m)*Number(d.rowHeight)-Number(d.scrollY)};
  },midi);
  const press=async (from,modifier,to=from,cancel=false)=>{
    const a=await point(from), b=await point(to);
    if (modifier) await page.keyboard.down(modifier);
    await page.mouse.move(a.x,a.y);await page.mouse.down();
    if (to!==from) await page.mouse.move(b.x,b.y,{steps:5});
    if (cancel) await key('Escape');
    await page.mouse.up();
    if (modifier) await page.keyboard.up(modifier);
    await settle();
  };
  const count=async n=>{
    const canFit=await button('显示所选音符').isEnabled();
    assert.equal(canFit,n>0,'selection presence; expected '+n);
    if (n>0) assert.ok((await page.locator('.inspector-heading').filter({hasText:'个音符'}).innerText()).endsWith(' · '+n+' 个音符'),await page.locator('.status-message').innerText());
  };
  const target=()=>page.getByRole('combobox',{name:'钢琴卷帘写入片段',exact:true});
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+a');await key(mod+'+Enter');await target().selectOption('r0');
  await button('显示全部音符').click();await settle();
  assert.equal(await roll().getAttribute('data-roll-regions'),'21');
  const initial=await revision();
  await press(60);await count(0);
  await press(60,mod);await count(3);
  await press(62,mod);await count(5);
  await press(60,mod);await count(2);
  await press(62,mod);await count(0);
  assert.equal(await revision(),initial);
  console.log('PASS default FL audition unchanged; toggle complete pitch rows, no write');
  await menu('settings');await button('操作与快捷键').click();
  await page.getByLabel('快捷键基础预设').selectOption('logic');
  await button('应用快捷键').click();await settle();await key('Escape');await settle();
  await press(60);await count(3);
  await press(63,'Shift');await count(6);
  await press(65,'Alt');await count(6);
  await press(66,undefined,60,true);await count(6);
  await press(62,undefined,60);await count(5);
  await press(61);await count(0);
  await press(60);await count(3);
  assert.equal(await revision(),initial);
  console.log('PASS Logic click, reverse drag, Shift range, Alt audition, Escape cancellation, empty row');
  await key('ArrowUp');
  const changed=structuredClone(base.parsed);
  const ids=new Set(['center','second','n4']);
  for(const pattern of changed.patterns)for(const n of pattern.notes)if(ids.has(n.id))n.midi++;
  assert.deepEqual(strip((await snapshot()).parsed),strip(changed));
  await key(mod+'+z');assert.deepEqual(strip((await snapshot()).parsed),strip(base.parsed));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(changed));
  console.log('PASS only eligible notes edited; cropped, folded, locked, aliases and loops unchanged; one undo/redo');
  await target().selectOption('r0');await button('仅显示写入片段').click();await settle();
  await press(61);
  await count(1);
  await key('ArrowDown');changed.patterns[0].notes[0].midi=60;
  const saved=await snapshot();
  assert.deepEqual(strip(saved.parsed),strip(changed));
  await reopen(saved.file);
  assert.deepEqual(strip((await snapshot()).parsed),strip(changed));
  await verifyExports(exportFile,eventsFor(changed));
  console.log('PASS isolated scope, saved and reopened with matched attacks');
});

const kit=makeProject();
kit.drumPresets=[{id:'kit',name:'Custom',mappings:[36,38,42].map((trigger,i)=>({
  id:'map'+i,trigger,name:'Trigger '+trigger,notes:[{id:'out'+i,instrumentId:'harp',midi:66+i,offsetBeats:0,durationBeats:.25,velocity:1}],
}))}];
Object.assign(kit.tracks[0],{drumPresetId:'kit',midiChannel:9});
kit.patterns[0].notes=[note('kick',0,36),note('kick2',q,36),note('snare',2*q,38),note('hat',3*q,42)];
await desktop(kit,async({page,key,button,settle,snapshot})=>{
  const base=await snapshot();
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+Enter');await button('显示全部音符').click();await settle();
  const row=midi=>page.locator('[data-testid=drum-row-header][data-midi="'+midi+'"] .drum-row-play');
  await row(36).click();await settle();
  assert.equal(await button('显示所选音符').isEnabled(),false);
  await row(36).click({modifiers:[mod]});await settle();
  assert.equal(await page.locator('.inspector-heading').filter({hasText:'个已选'}).innerText(),'2 个已选');
  await row(38).click({modifiers:['Shift']});await settle();
  assert.equal(await page.locator('.inspector-heading').filter({hasText:'个已选'}).innerText(),'3 个已选');
  await row(37).click({modifiers:[mod]});await settle();
  assert.equal(await page.getByRole('dialog').count(),0);
  await key('Delete');
  const want=structuredClone(base.parsed);
  want.patterns[0].notes=want.patterns[0].notes.slice(-1);
  assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  await key(mod+'+z');assert.deepEqual(strip((await snapshot()).parsed),strip(base.parsed));
  console.log('PASS drum row audition, multi-key selection and delete/undo; no mapping mutation');
});
