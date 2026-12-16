import assert from 'node:assert/strict';
import { desktop, makeProject, note } from './core-edit-harness.mjs';

const p=makeProject(24);
const names=['Dry','Echo 1 L','Echo 2 R','Echo 3 L'];
const pans=[100,40,160,40],strengths=[100,72,48,24];
const events=p.tracks.map((t,i)=>{
  const line=i%4,phrase=Math.floor(i/4);
  t.name=(phrase+1)+' '+names[line];t.pan=(pans[line]-100)/100;
  const n=note('orig-'+i,i*120,60+phrase,120);n.velocity=strengths[line]/100;
  p.patterns[i].name=t.name;p.patterns[i].notes=[n];
  return [n.tick,n.midi,strengths[line],pans[line]];
});
const strip=({modifiedAt,...rest})=>rest;
const check=project=>project.patterns.flatMap((pt,i)=>pt.notes.map(n=>[
  n.tick,n.midi,Math.round(n.velocity*project.tracks[i].volume*100),Math.round(100*(n.pan+project.tracks[i].pan)+100)
])).sort(([a],[b])=>a-b);
const expectedPans=events.map(row=>row[3]);

await desktop(p,async({page,snapshot,reopen,menu,settle,exportFile,queueLastExport,windowSize})=>{
  const source=await exportFile('nbs','bpm-7.5',expectedPans);
  assert.equal(source.rate,16);
  assert.deepEqual(source.notes.map(n=>[n.tick*120,n.midi,n.velocity]),events.map(e=>e.slice(0,3)));
  const choose=async preserve=>{
    const intact=await queueLastExport();
    await page.getByRole('menuitem',{name:'文件',exact:true}).click();
    await page.getByRole('menuitem',{name:'按网格导入 NBS…',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'按网格导入 NBS'});
    await dialog.getByLabel('源谱每拍格数').selectOption('8');
    const keep=dialog.getByRole('checkbox',{name:'保留原始分层'});
    assert.equal(await keep.isChecked(),false);
    if(preserve) {
      await keep.check();assert.match(await dialog.innerText(),/每层各建一轨/);
    }
    assert.equal(await dialog.evaluate(el=>[el,...el.querySelectorAll('.modal-body,section,label')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
    await dialog.getByRole('button',{name:'导入工程',exact:true}).click();await settle();await intact();
    return snapshot();
  };
  await windowSize(1050,720);
  const a=await choose(true),initial=a.parsed;
  assert.deepEqual(initial.tracks.map(t=>t.name),p.tracks.map(t=>t.name));
  assert.equal(initial.patterns.length,24);
  assert.equal(initial.regions.length,24);
  assert.deepEqual(check(initial),events);
  assert.equal(initial.provenance.metadata.preserveLayers,true);
  const b=(await choose(false)).parsed;
  assert.equal(b.tracks.length,1);assert.equal(b.patterns.length,1);
  assert.deepEqual(check(b),events);assert.equal(b.provenance.metadata.preserveLayers,undefined);
  console.log('PASS 24 physical voices versus one merged track; matching ticks, pitch, gain, pan and unchanged source');
  page=await reopen(a.file);
  assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  const target=initial.regions[2].id;
  await page.locator('[data-testid=region][data-region-id="'+target+'"]').click({position:{x:15,y:16}});
  await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
  await page.getByRole('menuitem',{name:'片段统一移调…',exact:true}).click();
  const shift=page.getByRole('dialog',{name:'片段统一移调'});
  await shift.getByLabel('移动半音').fill('1');await settle();
  await shift.getByRole('button',{name:'应用移调'}).click();await settle();
  const edited=structuredClone(initial);edited.patterns[2].notes[0].midi++;
  assert.deepEqual(strip((await snapshot()).parsed),strip(edited));
  await menu('undo');assert.deepEqual(strip((await snapshot()).parsed),strip(initial));
  await menu('redo');const saved=await snapshot();assert.deepEqual(strip(saved.parsed),strip(edited));
  page=await reopen(saved.file);assert.deepEqual(strip((await snapshot()).parsed),strip(edited));
  const altered=structuredClone(events);altered[2][1]++;
  const midi=await exportFile('mid'),out=await exportFile('nbs','bpm-7.5',expectedPans);
  assert.deepEqual(midi.notes.filter(n=>n.on).map(n=>[n.tick,n.midi]).sort(([a],[b])=>a-b),altered.map(e=>e.slice(0,2)));
  assert.deepEqual(out.notes.map(n=>[n.tick*120,n.midi,n.velocity]),altered.map(e=>e.slice(0,3)));
  const reimported=(await choose(true)).parsed;
  assert.deepEqual(reimported.tracks.map(t=>t.name),p.tracks.map(t=>t.name));
  assert.deepEqual(check(reimported),altered);
  console.log('PASS edit just the first right echo; one undo/redo, NBSX reopen, MIDI/NBS readback and 24 physical layer import');
});
