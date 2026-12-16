import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, seconds } from './core-edit-harness.mjs';
const p=makeProject(), q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.instruments.push(...['basedrum','snare'].map((id,i)=>({
  ...p.instruments[0],id, name:i?'Snare':'Kick',englishName:i?'Snare':'Kick',
  nbsIndex:i+2,sound:'minecraft:block.note_block.'+id,gmProgram:i?115:117,
})));
const presets = [
  [36,'底鼓',[['basedrum',66,0,1]]],
  [38,'军鼓',[['snare',64,0,1],['snare',70,.125,.5]]],
  [42,'闭镲',[['snare',74,0,.75]]],
  [46,'开镲',[['snare',72,0,1]]],
];
p.drumPresets=[{id:'kit',name:'Custom',mappings:presets.map(([trigger,name,hits])=>({
  id:'row'+trigger,trigger,name,notes:hits.map(([instrumentId,midi,offsetBeats,velocity],i)=>({
    id:'hit'+trigger+'-'+i,instrumentId,midi,offsetBeats,velocity,durationBeats:.125,
  })),
}))}];
p.tracks.forEach((t,i)=>{t.midiChannel=i===0?9:0;});
Object.assign(p.tracks[0],{name:'鼓组 A',instrumentId:'basedrum',drumPresetId:'kit'});
p.patterns[0].length=p.regions[0].length=8*q;
p.patterns[0].notes=[note('syncopated',120,46,90)];
const triggers=[
  [36,0,.8],[36,2*q,1],[38,q,.8],[38,3*q,.8],[46,120,.8],[46,8*q-240,.8],
  ...Array.from({length:8},(_,i)=>[42,i*480,i===0?.6:.8]),
];
const actual=triggers.flatMap(([key,tick,v])=>presets.find(r=>r[0]===key)[2]
  .map(([id,midi,offset,k])=>({instrument:id==='basedrum'?2:3,tick:tick+offset*q,midi,velocity:v*k})));
const expectedTime = tick => Math.min(2,tick/q)*.5+Math.max(0,tick/q-2)*.4;
const sorted=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
const strip=({modifiedAt,...rest})=>rest;

await desktop(p,async({page,key,menu,settle,snapshot,exportFile,reopen,button})=>{
  const region=i=>page.locator('[data-testid="region"][data-region-id="r'+i+'"]');
  const dialog=()=>page.getByRole('dialog',{name:'鼓组步进'});
  const grid=(midi,step)=>dialog().locator('[data-trigger="'+midi+'"][data-step-index="'+step+'"]');
  const click=async name=>{await dialog().getByRole('button',{name,exact:true}).click();await settle();};
  const open=async()=>{
    await page.getByRole('menuitem',{name:'轨道',exact:true}).click();
    await page.getByRole('menuitem',{name:'鼓组步进…',exact:true}).click();await dialog().waitFor();await settle();
  };
  const change=async (midi,col,modifiers=[])=>{await grid(midi,col).click({modifiers});await settle();};
  const pos=async (midi,col)=>{const b=await grid(midi,col).boundingBox();return [b.x+b.width/2,b.y+b.height/2];};
  const original=(await snapshot()).parsed;
  const pick=(i,modifiers=[])=>region(i).click({modifiers,position:{x:19,y:18}});
  await pick(0);await pick(1,[mod]);await open();
  assert.match(await dialog().getByRole('alert').innerText(),/一个鼓组/);
  await key('Escape');await pick(0);await open();await change(36,0);
  await key('Escape');assert.deepEqual(strip((await snapshot()).parsed),strip(original));
  console.log('PASS multi-target rejected; cancel restores untouched synthetic project');
  await open();assert.match(await dialog().innerText(),/保留 1 个非网格/);
  assert.ok(await button('应用步进').isDisabled());
  await page.mouse.move(...await pos(36,0));await page.mouse.down();await page.mouse.move(...await pos(36,6),{steps:6});await page.mouse.up();await settle();
  assert.equal(await dialog().locator('.drum-step-cell[aria-pressed=true]').count(),7);
  await key(mod+'+z');assert.equal(await dialog().locator('.drum-step-cell[aria-pressed=true]').count(),0);
  await key(mod+'+Shift+z');assert.equal(await dialog().locator('.drum-step-cell[aria-pressed=true]').count(),7);
  await click('撤销');
  await change(36,0);await change(36,8,['Shift']);
  await grid(38,4).focus();await key('Space');await change(38,12);
  await change(42,0);await click('每 2 步');
  await click('力度');const [x,y]=await pos(42,0);
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+20,{steps:5});await page.mouse.up();await settle();
  assert.equal(await grid(42,0).getAttribute('data-velocity'),'0.6');
  await click('开关');
  await dialog().getByLabel('步进时值').selectOption('32'); await settle();
  assert.doesNotMatch(await dialog().innerText(),/非网格/);
  assert.equal(await grid(46,1).getAttribute('aria-pressed'),'true');
  await change(42,3);
  await dialog().getByLabel('步进时值').selectOption('16'); await settle();
  assert.match(await dialog().innerText(),/保留 2 个非网格/);
  await click('撤销');assert.match(await dialog().innerText(),/保留 1 个非网格/);
  await click('下一页');await change(46,15);await click('上一页');
  assert.equal(await grid(36,8).getAttribute('data-velocity'),'1');
  assert.equal(await dialog().locator('.drum-step-cell[aria-pressed=true]').count(),12);
  console.log('PASS real drag, gesture undo/redo, Shift accent, keyboard hit, fill, velocity drag and next bar');
  if(process.env.NEONBS_STEPS_QA_PNG) await dialog().screenshot({path:process.env.NEONBS_STEPS_QA_PNG});
  // Inspect only scheduled sources in this isolated, muted synthetic renderer. The actual
  // WebAudio implementation still runs; no system output or microphone capture occurs.
  await page.evaluate(()=>{
    const start=AudioBufferSourceNode.prototype.start;
    window.stepSamples=[];
    AudioBufferSourceNode.prototype.start=function(...args){
      const pcm=this.buffer?.getChannelData(0);let peak=0;
      if(pcm)for(let i=0;i<pcm.length;i+=4)peak=Math.max(peak,Math.abs(pcm[i]));
      window.stepSamples.push({when:args[0],peak,frames:pcm?.length});
      return start.apply(this,args);
    };
  });
  await click('试听本页');
  await page.waitForFunction(()=>window.stepSamples.length>0 || document.querySelector('.drum-step-editor [role=alert]'));
  const error=await dialog().getByRole('alert').allTextContents();assert.deepEqual(error,[]);
  const pcm=await page.evaluate(()=>window.stepSamples);
  const first=actual.filter(h=>h.tick<4*q).sort((a,b)=>a.tick-b.tick);
  assert.equal(pcm.length,first.length);
  for(const [i,n] of pcm.entries()){
    assert.ok(n.frames>0 && n.peak>.001,'audible sample PCM');
    assert.ok(Math.abs(n.when-pcm[0].when-expectedTime(first[i].tick))<.000001,'sample timing mismatch '+i);
  }
  console.log('PASS non-silent mapped WebAudio sources:',pcm.length,'at tempo-aware times, including off-grid and double hits');
  await click('停止试听');await click('应用步进');await dialog().waitFor({state:'hidden'});
  const after=(await snapshot()).parsed;
  assert.deepEqual(after.drumPresets,p.drumPresets);
  assert.deepEqual(after.patterns.slice(1),p.patterns.slice(1));
  assert.deepEqual(after.regions,p.regions);assert.deepEqual(after.tracks,p.tracks);
  assert.deepEqual(sorted(after.patterns[0].notes.map(n=>[n.midi,n.tick,n.velocity])),sorted(triggers));
  assert.deepEqual(after.patterns[0].notes.find(n=>n.id==='syncopated'),p.patterns[0].notes[0]);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(original));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(after));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(after));
  const midi=await exportFile('mid'),nbs=await exportFile('nbs');
  const drumMidi=midi.notes.filter(n=>!n.name.startsWith('Voice '));
  assert.equal(midi.notes.length,(actual.length+23)*2);assert.equal(nbs.notes.length,actual.length+23);
  assert.deepEqual(sorted(drumMidi.map(n=>[n.name.endsWith('Kick')?2:3,n.midi,n.tick,n.on,n.velocity])),
    sorted(actual.flatMap(n=>[[n.instrument,n.midi,n.tick,true,Math.round(n.velocity*127)],[n.instrument,n.midi,n.tick+120,false,0]])));
  assert.deepEqual(sorted(nbs.notes.filter(n=>n.instrument!==0).map(n=>[n.instrument,n.midi,n.tick,n.velocity])),
    sorted(actual.map(n=>[n.instrument,n.midi,n.tick/120,Math.round(n.velocity*100)])));
  for(const n of actual){
    assert.ok(Math.abs(seconds(n.tick,midi.tempos)-expectedTime(n.tick))<.00001);
    assert.ok(Math.abs(seconds(n.tick/120,nbs.tempos,1/nbs.rate)-expectedTime(n.tick))<.00001);
  }
  console.log('PASS 24 tracks unchanged outside target; one undo/redo + fresh NBSX reopen; MIDI/NBS decoded',actual.length,'mapped hits from',triggers.length,'triggers');
});
