import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note, verifyExports } from './core-edit-harness.mjs';

const p=makeProject(),q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.patterns[0].notes=[note('a',0,61),note('b',0,65,720),note('passing',q/2,62,180),
  note('c',q,61,120),note('after-rest',3*q,67)];
p.patterns[1].notes=[note('crop-left',0,60),note('mid',q,60,120),note('second',q*1.5,64),note('crop-right',3*q,60)];
Object.assign(p.regions[1],{offset:q,start:q,length:2*q});
p.patterns[2].notes=[note('short',720,59),note('end',1200,63)];
p.patterns[9].notes.push(note('drum2',q*1.5,61));
p.tracks[9].midiChannel=9;
p.tracks[23].locked=true;
p.arrangementTrackGroups=[{id:'hidden',name:'Folded',trackIds:['t21','t22'],collapsed:true}];
const strip=({modifiedAt,...rest})=>rest;
const notes=doc=>doc.regions.flatMap(r=>doc.patterns.find(v=>v.id===r.patternId).notes
  .filter(n=>n.tick>=r.offset&&n.tick<r.offset+r.length)
  .map(n=>({track:Number(r.trackId.slice(1)),tick:r.start+n.tick-r.offset,midi:n.midi,duration:n.duration})));

await desktop(p,async({page,key,menu,settle,snapshot,reopen,exportFile,windowSize})=>{
  const base=(await snapshot()).parsed;
  const expected=structuredClone(base);
  for (const pt of expected.patterns) for (const n of pt.notes)
    if (['a','b','passing','mid','short'].includes(n.id)) n.duration=456;
  const roll=()=>page.locator('.piano-viewport canvas');
  const modal=()=>page.getByRole('dialog',{name:'音符整形'});
  const click=async(name)=>{await modal().getByRole('button',{name,exact:true}).click();await settle();};
  const choose=async(value)=>{await modal().getByLabel('收音方式').selectOption(value);await settle();};
  const apply=()=>modal().getByRole('button',{name:'应用时值'});
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const enter=async(all=true)=>{
    await roll().focus();if(all)await key(mod+'+a');
    await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
    await page.getByRole('menuitem',{name:'音符整形…',exact:true}).click();
    await modal().waitFor();await click('时值');await choose('legato');
  };
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+a');await key(mod+'+Enter');await roll().waitFor();
  assert.equal(await roll().getAttribute('data-roll-regions'),'21');
  const start=await revision();
  await enter();
  assert.match(await modal().innerText(),/延长 4 · 缩短 0 .*间距过长 1 · 保留长音 1 · 保留打击乐 2/);
  const fill=async(label,value)=>{await modal().getByLabel(label).fill(String(value));await settle();};
  await fill('留白 (tick)',480);
  assert.match(await modal().getByRole('alert').innerText(),/留白/);assert.equal(await apply().isDisabled(),true);
  await fill('留白 (tick)',24);await fill('最大起音间距 (tick)',479);
  assert.equal(await apply().isDisabled(),true);
  await fill('最大起音间距 (tick)',960);
  await modal().getByLabel('也缩短长音').check();await settle();
  assert.match(await modal().innerText(),/延长 4 · 缩短 1/);
  for(const [width,height] of [[1366,768],[1050,700]]) {
    await windowSize(width,height);await settle();
    const layout=await modal().evaluate(el=>{
      const panel=el.querySelector('.note-shape'),inputs=el.querySelectorAll('.note-release input,.note-release select');
      const r=el.getBoundingClientRect();
      return [panel.scrollWidth-panel.clientWidth,[...inputs].some(x=>{const b=x.getBoundingClientRect();return b.left<r.left-1||b.right>r.right+1;})];
    });
    assert.deepEqual(layout,[0,false]);
  }
  assert.equal(await revision(),start);
  await click('应用时值');
  const out=await snapshot();assert.deepEqual(strip(out.parsed),strip(expected));
  await key(mod+'+z');assert.deepEqual(strip((await snapshot()).parsed),strip(base));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(expected));
  console.log('PASS 24 tracks, chord alignment, long rest, optional shortening, invalid gap, crop, drum and hidden lanes; 5 changes one undo');
  page=await reopen(out.file);assert.deepEqual(strip((await snapshot()).parsed),strip(expected));
  await verifyExports(exportFile,notes(expected),[[0,.5/q],[2*q,.4/q]]);
  await page.locator('[data-testid=region][data-region-id=r0]').click({position:{x:14,y:15}});
  await key(mod+'+Enter');await roll().waitFor();
  await page.getByRole('button',{name:'显示全部音符',exact:true}).click();await settle();
  const point=await roll().evaluate(el=>{
    const r=el.getBoundingClientRect(),d=el.dataset;
    return {x:r.x+12,y:r.y+42+(127.5-61)*Number(d.rowHeight)-Number(d.scrollY)};
  });
  await page.keyboard.down(mod);await page.mouse.click(point.x,point.y);await page.keyboard.up(mod);await settle();
  await enter(false);
  await modal().getByLabel('连至').selectOption('selected');await settle();
  assert.match(await modal().innerText(),/跨过未选/);assert.equal(await apply().isDisabled(),true);
  const ack=()=>modal().locator('.release-warning input');
  await ack().check();await settle();assert.equal(await apply().isEnabled(),true);
  await fill('留白 (tick)',1);assert.equal(await ack().isChecked(),false);
  await fill('留白 (tick)',0);await ack().check();await click('应用时值');
  expected.patterns[0].notes[0].duration=960;
  const selected=await snapshot();assert.deepEqual(strip(selected.parsed),strip(expected));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(out.parsed));
  console.log('PASS real pitch-row selection, crossing confirmation, unchanged passing note, one undo and exact adjacent release');
});
