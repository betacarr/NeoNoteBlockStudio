import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note } from './core-edit-harness.mjs';

const p=makeProject(24),q=p.ppq;
p.tempos.push({tick:1440,bpm:60});
p.cycle={start:q,end:2*q,enabled:true};
p.tracks[2].solo=true;
p.tracks[0].delay={enabled:true,mode:'tail',timeUnit:'beats',interval:.5,tail:1,feedback:.5,wet:.6,
  attack:0,decay:.25,sustain:.7,release:.5,releaseOffset:0,panAmount:.75,panMode:'left-right'};
p.patterns[0].notes=[note('a',q,60),note('a-top',q,72)];
p.patterns[1].notes=[note('b',2*q,64),note('b-top',2*q,74)];
p.patterns[1].notes[1].muted=true;
p.arrangementTrackGroups=[{id:'g',name:'Folded',trackIds:['t8','t9'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,settle,snapshot,windowSize,menu,exportFile})=>{
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  const choose=async(i,modifiers=[])=>{
    await page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:14,y:16}});
    await settle();
  };
  const action=async(menu,name)=>{
    await page.getByRole('menuitem',{name:menu,exact:true}).click();
    await page.getByRole('menuitem',{name,exact:true}).click();await settle();
  };
  const dialog=page.getByRole('dialog',{name:'音符整形'});
  const click=async(name)=>{await dialog.getByRole('button',{name,exact:true}).click();await settle();};
  const input=async(name,value)=>{await dialog.getByLabel('力度'+name,{exact:true}).fill(value);await settle();};
  const audition=async side=>{
    await click(side==='A'?'A 原力度':'B 调整后');
    try {await dialog.getByText(side+' 正在试听',{exact:true}).waitFor({timeout:4000});}
    catch(e) {assert.fail((await dialog.innerText())+'\\n'+e);}
  };
  const before=(await snapshot()).parsed, rev0=await rev();
  const wire=await exportFile('mid');
  // Observe the isolated renderer's scheduled graph without changing its audio,
  // scheduling times or media. This process is always launched --mute-audio.
  await page.evaluate(()=>{
    const start=AudioBufferSourceNode.prototype.start, stop=AudioBufferSourceNode.prototype.stop;
    const nodes=new Map(),gainFor=new WeakMap();
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(...args) {
      if(this instanceof AudioBufferSourceNode && args[0] instanceof GainNode)gainFor.set(this,args[0]);
      return connect.apply(this,args);
    };
    window.observedSources=()=>[...nodes.values()];
    AudioBufferSourceNode.prototype.start=function(...args) {
      const value=start.apply(this,args);
      nodes.set(this,{at:args[0]??this.context.currentTime,gain:gainFor.get(this)?.gain.value,stopped:false});
      this.addEventListener('ended',()=>{nodes.get(this).stopped=true;});
      return value;
    };
    AudioBufferSourceNode.prototype.stop=function(...args) {
      if(nodes.has(this))nodes.get(this).stopped=true;
      return stop.apply(this,args);
    };
  });
  const sources=()=>page.evaluate(()=>window.observedSources());
  await choose(0);await choose(1,[mod]);
  await key(mod+'+Enter');const roll=page.locator('.piano-viewport canvas');await roll.waitFor();
  await windowSize(1100,735);
  const open=async()=>{
    await roll.focus();await key(mod+'+a');
    await action('编辑','音符整形…');await dialog.waitFor();await click('力度动态');
  };
  await open();
  assert.ok(await dialog.getByRole('button',{name:'B 调整后'}).isDisabled());
  await input('动态比例','0');await input('中心','40');
  await audition('A');
  const first=await sources();
  assert.equal(first.length,7);
  const offsets=events=>events.map(e=>Math.round((e.at-events[0].at)*1000));
  assert.deepEqual(offsets(first),[0,0,250,250,750,750,750]);
  await audition('B');
  const both=await sources(),second=both.slice(7);
  assert.equal(second.length,7);
  assert.ok(both.slice(0,7).every(s=>s.stopped));assert.deepEqual(offsets(second),offsets(first));
  second.forEach((s,i)=>assert.ok(first[i].gain>0 && Math.abs(s.gain/first[i].gain-.5)<.00001));
  await input('中心','70');assert.ok((await sources()).every(s=>s.stopped));
  assert.ok(await dialog.getByRole('button',{name:'停止试听'}).isDisabled());
  await audition('B');await click('力度渐变');assert.ok((await sources()).every(s=>s.stopped));
  await audition('B');await click('停止试听');assert.ok((await sources()).every(s=>s.stopped));
  await click('多点力度');assert.ok(await dialog.getByRole('button',{name:'B 调整后'}).isDisabled());
  await audition('A');await key('Escape');await dialog.waitFor({state:'hidden'});
  assert.ok((await sources()).every(s=>s.stopped));assert.equal(await rev(),rev0);
  assert.deepEqual(strip((await snapshot()).parsed),strip(before));assert.deepEqual(await exportFile('mid'),wire);
  console.log('PASS A/B: 7 original and 7 half-gain web audio sources, dry + wet, identical timing; edit/tab/stop/Escape stop, no project/MIDI changes');
  await open();await input('动态比例','0');await input('中心','40');await audition('B');
  await click('应用动态');await dialog.waitFor({state:'hidden'});assert.ok((await sources()).every(s=>s.stopped));
  assert.equal((await snapshot()).parsed.patterns[0].notes[0].velocity,.4);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(before));
  console.log('PASS applying while sounding releases the preview; a single undo restores the pre-audition score');
});
