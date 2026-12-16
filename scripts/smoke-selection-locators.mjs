import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos.push({tick:2*q,bpm:150});
p.timeSignatures.push({tick:3*q,numerator:5,denominator:8});
p.cycle={start:q,end:2*q,enabled:false};
p.patterns[0].notes=[note('cropped',0,76),note('start',q,55),note('out',3*q,58)];
Object.assign(p.regions[0],{offset:q,start:q/2,length:2*q});
p.patterns[20].notes=[note('tail',3*q,74,5*q/2)];
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'folder',name:'Folded',trackIds:['t21','t22'],collapsed:true}];
for(const i of [21,22,23]) p.regions[i].start=8*q;
const strip=({modifiedAt,...rest})=>rest;
const expected=p.regions.flatMap(r=>p.patterns.find(pt=>pt.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset&&n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));
await desktop(p,async({page,key,menu,button,settle,windowSize,snapshot,reopen,exportFile})=>{
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  const roll=()=>page.locator('.piano-viewport canvas');
  const playback=async(name)=>{
    await page.getByRole('menuitem',{name:'播放',exact:true}).first().click();
    await page.getByRole('menuitem',{name:new RegExp('^'+name)}).click();await settle();
  };
  const base=(await snapshot()).parsed;
  const at=async(start,end,enabled=true)=>{
    const saved=await snapshot();
    assert.deepEqual(strip(saved.parsed),strip({...base,cycle:{start,end,enabled}}));
    return saved.file;
  };
  const region=page.locator('[data-testid=region][data-region-id=r0]');
  await region.click({position:{x:14,y:15}});
  const initial=await rev();
  await key(mod+'+u');assert.equal(await rev(),initial);
  await menu('settings');await button('操作与快捷键').click();
  await page.getByLabel('快捷键基础预设').selectOption('logic');
  await button('应用快捷键').click();await settle();await key('Escape');await settle();
  await region.click({position:{x:14,y:15}});await key(mod+'+a');await key(mod+'+u');
  await at(0,4*q);
  const clips=await rev();await key(mod+'+u');assert.equal(await rev(),clips);
  await menu('undo');await at(q,2*q,false);await menu('redo');await at(0,4*q);
  console.log('PASS FL ignores unassigned Cmd/Ctrl+U; Logic sets clip bounds, no duplicate history, disabled range restored');
  await key(mod+'+Enter');await roll().waitFor();
  assert.equal(await roll().getAttribute('data-roll-regions'),'21');
  await roll().focus();
  const empty=await rev();await key(mod+'+u');
  assert.equal(await rev(),empty);
  assert.match(await page.locator('.status-message').innerText(),/请先在钢琴卷帘选择音符/);
  await key(mod+'+a');await key(mod+'+u');await at(q/2,11*q/2);
  const beforePlay=await rev();
  await menu('play');await page.locator('.play-button.is-playing').waitFor();
  const wrap=await page.evaluate(async()=>{
    const read=()=>document.querySelector('[data-testid=transport-position]').textContent;
    const start=performance.now();
    let b=false,last='',count=0;
    while (performance.now()-start<6500) {
      await new Promise(r=>requestAnimationFrame(r));
      const value=read();
      if(value===last)continue;
      const [bar,beat,part]=value.split('.').map(Number);
      if (b && bar===1) return {before:last,after:value,steps:count,early:beat===1&&part<50};
      if (bar>2) return {overflow:value};
      if (bar===2) b=true;
      last=value;count++;
    }
    return {timeout:last};
  });
  await menu('play');await page.locator('.play-button.is-playing').waitFor({state:'hidden'});
  assert.ok(wrap.before?.startsWith('2.')&&wrap.after?.startsWith('1.')&&!wrap.early,JSON.stringify(wrap));
  assert.equal(await rev(),beforePlay);
  console.log('PASS live muted transport wraps inside selected note range',wrap);

  await windowSize(1050,720);await playback('按所在小节循环');
  const file=await at(0,11*q/2);
  await menu('undo');await at(q/2,11*q/2);
  await menu('redo');await at(0,11*q/2);
  await playback('按所选音符循环');await at(q/2,11*q/2);
  await menu('undo');await at(0,11*q/2);
  console.log('PASS 21 selected tracks: cropped attacks, long final release on the 5/8 barline, empty note focus is not a clip fallback');
  await reopen(file);await at(0,11*q/2);
  await verifyExports(exportFile,expected,[[0,.5/q],[2*q,.4/q]],[[0,4,4],[3*q,5,8]]);
  console.log('PASS fresh NBSX cycle plus unchanged MIDI and NBS note events for all 24 tracks');
});
