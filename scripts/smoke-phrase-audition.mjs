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
p.regions[1].muted=true;
p.arrangementTrackGroups=[{id:'g',name:'Folded',trackIds:['t8','t9'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,settle,snapshot,windowSize,button,exportFile})=>{
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  const group=()=>page.locator('.region.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.regionId).sort());
  const choose=async(i,modifiers=[])=>{
    await page.locator('[data-testid=region][data-region-id=r'+i+']').click({modifiers,position:{x:14,y:16}});
    await settle();
  };
  const action=async(menu,name)=>{
    await page.getByRole('menuitem',{name:menu,exact:true}).click();
    await page.getByRole('menuitem',{name,exact:true}).click();await settle();
  };
  const dialog=page.getByRole('dialog',{name:'试听所选乐句'});
  const open=async()=>{await action('播放','试听所选乐句…');await dialog.waitFor();};
  const option=dialog.getByRole('checkbox',{name:'临时包含静音项'});
  const play=async()=>{
    await dialog.getByRole('button',{name:'播放选段',exact:true}).click();
    try {await dialog.getByText('正在试听',{exact:true}).waitFor();}
    catch(e){assert.fail((await dialog.innerText())+'\n'+e);}
  };
  const before=(await snapshot()).parsed, rev0=await rev();
  const wire=await exportFile('mid');
  // Observe the isolated renderer's scheduled graph without changing its audio,
  // scheduling times or media. This process is always launched --mute-audio.
  await page.evaluate(()=>{
    const start=AudioBufferSourceNode.prototype.start, stop=AudioBufferSourceNode.prototype.stop;
    const nodes=new Map();
    window.observedSources=()=>[...nodes.values()];
    AudioBufferSourceNode.prototype.start=function(...args) {
      const value=start.apply(this,args);
      nodes.set(this,{at:args[0]??this.context.currentTime,stopped:false});
      return value;
    };
    AudioBufferSourceNode.prototype.stop=function(...args) {
      if(nodes.has(this))nodes.get(this).stopped=true;
      return stop.apply(this,args);
    };
  });
  const sources=()=>page.evaluate(()=>window.observedSources());
  await choose(0);await choose(1,[mod]);
  await windowSize(1100,735);await open();
  assert.match(await dialog.innerText(),/4 次所选起音 · 2 轨/);
  assert.match(await dialog.innerText(),/6 次有效触发/);
  await play();
  const first=await sources();
  assert.equal(first.length,6);
  assert.deepEqual(first.map(s=>Math.round((s.at-first[0].at)*1000)),[0,0,250,250,750,750]);
  await option.check();await settle();
  assert.match(await dialog.innerText(),/8 次有效触发/);
  assert.ok((await sources()).every(s=>s.stopped));
  await play();
  assert.equal((await sources()).length,14);
  await key('Escape');await dialog.waitFor({state:'hidden'});
  assert.ok((await sources()).slice(6).every(s=>s.stopped));
  assert.deepEqual(await group(),['r0','r1']);assert.equal(await rev(),rev0);
  assert.deepEqual(strip((await snapshot()).parsed),strip(before));
  console.log('PASS 24 tracks: scheduled 6 then 8 real sources, tempo transition 0/250/750 ms, Escape cleared delayed voices');
  await key(mod+'+Enter');const roll=page.locator('.piano-viewport canvas');await roll.waitFor();
  await button('显示全部音符').click();await roll.focus();await action('编辑','按条件选择音符…');
  const filter=page.getByRole('dialog',{name:'按条件选择音符'});
  assert.match(await filter.innerText(),/匹配 2 个音符 · 2 个片段/);
  await filter.getByRole('button',{name:'应用选择',exact:true}).click();await settle();
  await roll.focus();await open();
  assert.match(await dialog.innerText(),/2 次所选起音 · 2 轨/);
  assert.match(await dialog.innerText(),/3 次有效触发/);
  await option.check();await settle();await play();
  assert.equal((await sources()).length,18);
  await dialog.getByRole('button',{name:'停止试听'}).click();await settle();
  assert.ok((await sources()).slice(14).every(s=>s.stopped));
  await dialog.getByRole('button',{name:'完成'}).click();await settle();
  assert.equal(await rev(),rev0);
  assert.deepEqual(strip((await snapshot()).parsed),strip(before));
  assert.deepEqual(await exportFile('mid'),wire);
  assert.equal((await exportFile('nbs')).notes.length,1);
  console.log('PASS multi-roll selection and explicit mute override are isolated; saved project, MIDI and original solo mix unchanged');
});
