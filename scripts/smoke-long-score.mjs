// Exercise a continuous, native editor workflow, not independent API calls.
// Build first; node scripts/smoke-long-score.mjs. No real profile/project.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { desktop,makeProject,note,mod,seconds } from './core-edit-harness.mjs';

const p=makeProject(), q=p.ppq, bars=64, beats=bars*4, span=beats*q, step=q/8;
p.tempos.push({tick:span,bpm:150});
p.timeSignatures.push({tick:span,numerator:5,denominator:8});
p.cycle={start:0,end:span,enabled:false};
p.markers=[{id:'a-marker',name:'Second',tick:span}];
p.arrangementTrackGroups=[{id:'held',name:'Folded',trackIds:['t21','t22'],collapsed:true}];
p.tracks[9].midiChannel=9;
p.tracks[23].locked=true;
for (const [i,pt] of p.patterns.entries()) {
  pt.length=p.regions[i].length=span;
  const n=(j,tick,pitch)=>note('n'+i+'-'+j,tick,pitch,120);
  pt.notes=i===0?Array.from({length:beats},(_,j)=>[
    n(4*j,j*q,56),n(4*j+1,j*q,60),n(4*j+2,j*q,63),n(4*j+3,j*q+480,54),
  ]).flat():Array.from({length:beats*2},(_,j)=>n(j,j*480,54+i));
}
const strip=({modifiedAt,...rest})=>rest;
const sha=data=>createHash('sha256').update(JSON.stringify(data,(_,v)=>v && typeof v==='object' && !Array.isArray(v) ?
  Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
const canonical=sorted=>sorted.sort((a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2]||a[3]-b[3]||a[4]-b[4]);
const timed=(data)=>{
  const pt=new Map(data.patterns.map(t=>[t.id,t]));
  return canonical(data.regions.flatMap(r=>pt.get(r.patternId).notes.map(n=>
    [Number(r.trackId.slice(1)),r.start+n.tick-r.offset,n.midi,Math.round(n.velocity*1000),n.duration])));
};
function expected(repeat,transpose,strum,envelope) {
  const rows=[];
  for (const [i,pt] of p.patterns.entries()) {
    for (const copy of (repeat && i<=20?[0,1]:[0])) for (const n of pt.notes) {
      const pitch=n.midi+(transpose && copy && i!==9?1:0);
      const pos=(n.tick/q)%2;
      const rank=strum && i===0 && Number.isInteger(pos) ?
        (pos===0 ? [56,60,63] : [63,60,56]).indexOf(n.midi) : 0;
      rows.push([i,n.tick+copy*span+rank*step,pitch,envelope && i<=20 && pitch>=68?600:800,n.duration]);
    }
  }
  return canonical(rows);
}
function compare(rows,wanted,tag) {
  assert.equal(rows.length,wanted.length,tag+' count');
  for (let k=0;k<rows.length;k++) {
    if(rows[k].some((v,i)=>v!==wanted[k][i])) assert.deepEqual(rows[k],wanted[k],tag+' event '+k);
  }
}
const tempos=[[0,.5/q],[span,.4/q]];
const frames=[];
async function measure(name,fn) {
  const t=performance.now();
  const value=await fn();
  const ms=Math.round(performance.now()-t);
  frames.push([name,ms]);console.log(name+': '+ms+' ms');return value;
}
await desktop(p,async({page,key,menu,snapshot,reopen,settle,exportFile})=>{
  page.setDefaultTimeout(30000);
  const dialog=()=>page.getByRole('dialog');
  const field=name=>dialog().getByLabel(name,{exact:true});
  const button=name=>dialog().getByRole('button',{name,exact:true});
  const click=async name=>{await button(name).click();await settle();};
  const choose=async(name,option)=>{await dialog().getByRole('combobox',{name,exact:true}).selectOption(option);await settle();};
  const fill=async(name,value)=>{await field(name).fill(String(value));await settle();};
  const revisions=()=>page.locator('.studio').getAttribute('data-revision').then(Number);
  const show=async name=>{
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    const item=page.getByRole('menuitem',{name:name+'…',exact:true});
    assert.ok(await item.isEnabled(),name+' disabled: '+(await page.locator('[role=menu]').allInnerTexts()).join(' '));
    await item.click();
    await page.getByRole('dialog',{name,exact:true}).waitFor();await settle();
  };
  async function apply(name,writes=true) {
    const before=await revisions();
    assert.equal(await button(name).isDisabled(),false,name+': '+await dialog().innerText());
    await measure(name,()=>click(name));
    assert.equal(await dialog().count(),0,name+' dialog still open '+(await dialog().allInnerTexts()).join(' '));
    assert.equal(await revisions(),before+Number(writes),name+' revision');
  }
  const history=[];
  async function checkpoint(name,wanted) {
    const result=await snapshot(),data=result.parsed;
    compare(timed(data),wanted,name);
    for(const k of ['tracks','arrangementTrackGroups','cycle','tempos','timeSignatures','markers'])
      assert.deepEqual(data[k],p[k],name+': '+k);
    for (const i of [21,22,23]) {
      assert.deepEqual(data.regions.find(r=>r.id==='r'+i),p.regions[i]);
      assert.equal(sha(data.patterns.find(pt=>pt.id==='p'+i)),sha(p.patterns[i]),name+' protected voice '+i);
    }
    history.push(sha(strip(data)));return result;
  }
  const base=expected(false,false,false,false), twice=expected(true,false,false,false),
    shifted=expected(true,true,false,false), staggered=expected(true,true,true,false), finished=expected(true,true,true,true);
  await checkpoint('base',base);
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:16,y:16}});
  await key(mod+'+a');
  await show('多次重复片段');await fill('新增份数',1);
  await choose('副本类型','linked');await apply('重复片段');
  const linked=(await checkpoint('linked',twice)).parsed;
  assert.equal(linked.patterns.length,24);assert.equal(linked.regions.length,45);
  await show('片段统一移调');assert.match(await dialog().innerText(),/共享/);
  await key('Escape');
  await show('原位解除共享');await apply('原位解除共享');
  const detached=(await checkpoint('detached',twice)).parsed;
  assert.equal(detached.patterns.length,45);
  await show('片段统一移调');await fill('移动半音',1);await apply('应用移调');
  await checkpoint('shifted',shifted);
  const owner=async()=>page.evaluate(()=>document.activeElement.closest('[data-editor-area]')?.dataset.editorArea);
  assert.equal(await owner(),'arrangement','menu must give Ctrl+A back to arrangement');
  await key(mod+'+a');
  assert.equal(await page.locator('.region.selected').count(),42);
  await show('按轨合并片段');await apply('按轨合并');
  const joined=(await checkpoint('joined',shifted)).parsed;
  assert.equal(joined.regions.length,24);
  console.log('PASS one editor: linked repeat, unsafe edit refused, unlink, transpose second half only, join with timeline unchanged');
  await measure('open roll',async()=>{
    assert.equal(await owner(),'arrangement','menu must give Ctrl+Enter back to arrangement');
    await key(mod+'+Enter');await page.locator('.editor-panels[data-view="piano"]').waitFor();
    const roll=page.locator('.piano-viewport canvas');
    assert.equal(await roll.getAttribute('data-roll-notes'),'22528');
    assert.equal(await roll.getAttribute('data-roll-regions'),'21');
    await roll.focus();await key(mod+'+a');
  });
  // Count only sorted/serialized multi-roll selection lists, never names,
  // notes or arbitrary document payloads. Undo hooks before any edits.
  const sample=await page.evaluate(async()=>{
    const sort=Array.prototype.sort,stringify=JSON.stringify;
    const telemetry={sorts:0,contexts:0,milliseconds:0,characters:0};
    const isList=a=>Array.isArray(a) && a.length>20000 && typeof a[0]==='string' && a[0].startsWith('roll:');
    let fit=0;
    try {
      Array.prototype.sort=function(...args) {
        if (!isList(this)) return sort.apply(this,args);
        const t=performance.now(),result=sort.apply(this,args);
        telemetry.sorts++;telemetry.milliseconds+=performance.now()-t;
        return result;
      };
      JSON.stringify=function(value,...args) {
        if (!Array.isArray(value) || !isList(value.at(-1))) return stringify(value,...args);
        const t=performance.now(),result=stringify(value,...args);
        telemetry.contexts++;telemetry.characters+=result.length;telemetry.milliseconds+=performance.now()-t;
        return result;
      };
      const button=document.querySelector('button[aria-label="显示所选音符"]');
      if (!button || button.disabled) throw new Error('lost roll selection before fit');
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
      const t=performance.now();
      for(let i=0;i<8;i++) {button.click();await frame();await frame();}
      fit=Math.round(performance.now()-t);
    } finally {Array.prototype.sort=sort;JSON.stringify=stringify;}
    return {...telemetry,fit};
  });
  console.log('FIT PROBE: '+JSON.stringify(sample));
  assert.equal(sample.sorts,0,'fit must not sort the same 22528 IDs again');
  assert.equal(sample.contexts,0,'fit must not serialize the same selection context again');
  await measure('strum preview',async()=>{await show('音符整形');await click('和弦扫弦');});
  assert.match(await dialog().innerText(),/共 512 个和弦/);
  await apply('应用扫弦');
  await checkpoint('strummed',staggered);
  await show('按条件选择音符');await choose('音符条件','range');
  await fill('最低音高',68);await fill('最高音高',127);
  assert.match(await dialog().innerText(),/匹配 7680 个音符/);
  await apply('应用选择',false);
  assert.equal(await owner(),'piano','filter command must return to roll');
  await show('音符整形');await click('多点力度');
  assert.match(await dialog().innerText(),/7680 个音符/);
  await choose('选择力度控制点','0');await fill('控制点增减百分点',-20);
  await choose('选择力度控制点','1');await fill('控制点增减百分点',-20);
  await apply('应用曲线');
  const final=await checkpoint('envelope',finished);
  console.log('PASS 512 chords into 1024 delayed notes and 7680 filtered velocity changes; no drum transposition, folded or locked collateral');
  assert.equal(history.length,7);
  for (let i=5;i>=0;i--) {
    await menu('undo');const data=(await snapshot()).parsed;
    assert.equal(sha(strip(data)),history[i],'undo step '+i);
  }
  for (let i=1;i<=6;i++) {
    await menu('redo');const data=(await snapshot()).parsed;
    assert.equal(sha(strip(data)),history[i],'redo step '+i);
  }
  page=await reopen(final.file);page.setDefaultTimeout(30000);
  const reopened=(await snapshot()).parsed;
  assert.equal(sha(strip(reopened)),history.at(-1));
  console.log('PASS exact undo ×6, redo ×6, fresh NBSX process and document-equivalent readback: '+history.at(-1));
  const midi=await measure('MIDI export',()=>exportFile('mid')), nbs=await measure('NBS export',()=>exportFile('nbs'));
  assert.deepEqual(midi.meters,[[0,4,4],[span,5,8]]);
  const actual=canonical(midi.notes.map(n=>[Number(n.name.slice(6)),n.tick,n.midi,Number(n.on),n.velocity]));
  const reference=canonical(finished.flatMap(([track,tick,pitch,v,duration])=>[
    [track,tick,pitch,1,Math.round(127*v/1000)],[track,tick+duration,pitch,0,0],
  ]));
  compare(actual,reference,'MIDI on/off');
  const hits=canonical(nbs.notes.map(n=>[0,n.tick,n.midi,n.instrument,n.velocity]));
  compare(hits,canonical(finished.map(([,tick,pitch,v])=>[0,tick/step,pitch,0,v/10])),'NBS');
  for (const [,tick] of finished) {
    const target=seconds(tick,tempos);
    assert.ok(Math.abs(seconds(tick,midi.tempos)-target)<.00002,'SMF clock '+tick);
    assert.ok(Math.abs(seconds(tick/step,nbs.tempos,1/nbs.rate)-target)<.00002,'NBS clock '+tick);
  }
  console.log('PASS independent wire readback: '+reference.length+' MIDI events, '+hits.length+' NBS attacks, 120 → 150 BPM, 4/4 → 5/8');
  console.log('ACTION TIMES (ms, includes two frame settles, not performance guarantees)',JSON.stringify(frames));
});
