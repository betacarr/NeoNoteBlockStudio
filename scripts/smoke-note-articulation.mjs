import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.patterns[0].notes=[note('head',0,61,960),note('middle',1440,63,480),note('barline',3*q,64,2*q)];
p.regions[0].length=p.patterns[0].length=6*q;
p.patterns[1].notes=[note('crop-left',0,60),note('inside',q,60,720),note('crop-right',3*q,60)];
Object.assign(p.regions[1],{offset:q,start:q,length:2*q});
p.patterns[2].notes=[note('chord',720,57,480),note('partner',720,65,960)];
p.tracks[9].midiChannel=9;
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'hidden',name:'Folded',trackIds:['t21','t22'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
const notes=doc=>doc.regions.flatMap(r=>doc.patterns.find(v=>v.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset&&n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));

await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,windowSize})=>{
  const base=(await snapshot()).parsed;
  const original=new Set(base.patterns.flatMap(pt=>pt.notes.map(n=>n.id)));
  function expectParts(doc,step) {
    const ids=doc.patterns.flatMap(pt=>pt.notes.map(n=>n.id));
    assert.equal(ids.length,new Set(ids).size);
    assert.equal(ids.filter(id=>!original.has(id)).length,step?58:1);
    const candidate=structuredClone(doc),expected=structuredClone(base);
    for(const [i,pt] of expected.patterns.entries()) {
      pt.notes=pt.notes.flatMap(n=>{
        if(i>=21 || n.id.startsWith('crop-') || (!step && n.id!=='barline')) return [n];
        const length=step || q;
        return Array.from({length:n.duration/length},(_,j)=>({...n,id:j?'new':n.id,tick:n.tick+j*length,duration:length}));
      });
      for(const n of candidate.patterns[i].notes) if(!original.has(n.id)) n.id='new';
    }
    assert.deepEqual(strip(candidate),strip(expected));
  }
  const roll=()=>page.locator('.piano-viewport canvas');
  const modal=()=>page.getByRole('dialog',{name:'音符整形'});
  const click=async(name)=>{await modal().getByRole('button',{name,exact:true}).click();await settle();};
  const choose=async(value)=>{await modal().getByLabel('切分方式').selectOption(value);await settle();};
  const apply=()=>modal().getByRole('button',{name:'应用切分'});
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const enter=async(all=true)=>{
    await roll().focus();if(all)await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await modal().waitFor();await click('时值');await click('音符切分');
  };
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+a');await key(mod+'+Enter');await roll().waitFor();
  assert.equal(await roll().getAttribute('data-roll-regions'),'21');
  const start=await revision();
  await menu('stop');await menu('next-bar');await enter();await choose('cut');
  assert.match(await modal().innerText(),/切分 1 个 · 保留 23 个 · 新增 1 次/);
  await click('应用切分');
  expectParts((await snapshot()).parsed,0);
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  assert.notEqual(await revision(),start);
  console.log('PASS actual barline cut through one held note at 4 PPQ, other selected and hidden notes intact');
  await enter();await click('8');
  const ack=()=>modal().locator('.release-warning input');
  assert.match(await modal().innerText(),/NBS 同音/);assert.equal(await apply().isDisabled(),true);
  await ack().check();await settle();assert.equal(await apply().isEnabled(),true);
  await click('6');assert.equal(await ack().isChecked(),false);
  await choose('step');await click('8 格/拍');
  assert.equal(await ack().count(),0);
  assert.match(await modal().innerText(),/切分 24 个 · 保留 0 个 · 新增 58 次/);
  for (const [w,h] of [[1366,768],[1050,700]]) {
    await windowSize(w,h);await settle();
    const layout=await modal().evaluate(el=>{
      const panel=el.querySelector('.note-shape'),r=panel.getBoundingClientRect();
      const controls=[...panel.querySelectorAll('button,select,input')].map(c=>c.getBoundingClientRect());
      return [panel.scrollWidth-panel.clientWidth,controls.some(c=>c.left<r.left-1||c.right>r.right+1)];
    });
    assert.deepEqual(layout,[0,false]);
  }
  await click('应用切分');
  const out=await snapshot();expectParts(out.parsed,120);
  await enter(false);assert.match(await modal().locator('.shape-nav').innerText(),/82 个音符/);
  await key('Escape');await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(out.parsed));
  console.log('PASS 24 tracks, 58 fresh attacks, 82 selected pieces, 8/12 NBS warnings, cropped/locked/folded lanes and one undo/redo');
  page=await reopen(out.file);assert.deepEqual(strip((await snapshot()).parsed),strip(out.parsed));
  await verifyExports(exportFile,notes(out.parsed),[[0,.5/q],[2*q,.4/q]]);
  console.log('PASS actual NBSX reopen and independent MIDI/NBS attack and full release checks');
});
