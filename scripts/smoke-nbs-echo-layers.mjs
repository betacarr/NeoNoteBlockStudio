import assert from 'node:assert/strict';
import { fromArrayBuffer } from '@nbsjs/core';
import { desktop, makeProject, note } from './core-edit-harness.mjs';
import { writeFile } from 'node:fs/promises';

const p=makeProject(24);
p.name='24 voices - echo layering';
p.tracks[0].name='Lead';
p.tracks[0].delay={enabled:true,mode:'tail',timeUnit:'beats',interval:.125,feedback:.5,wet:1,
  panAmount:.5,attack:0,decay:.25,sustain:.7,release:.5,releaseOffset:0,tail:.375};
p.patterns[0].notes=[note('first',0,66,120),note('second',120,67,120),note('unison',120,67,120),note('third',240,69,120)];
const clean=({modifiedAt,...rest})=>rest;
const read=bytes=>fromArrayBuffer(Uint8Array.from(bytes).buffer);
function sound(song){
  return song.layers.all.flatMap(l=>l.notes.getTicks.map(tick=>{
    const n=l.notes.all[tick];
    return [tick,n.instrument,n.key,n.velocity*l.volume/100,l.stereo?(n.panning+l.stereo)/2:n.panning,n.pitch];
  })).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

await desktop(p,async({snapshot,menu,settle,windowSize,reopen,page,exportFile,readLastExport,queueLastExport})=>{
  const base=await snapshot();
  await windowSize(1050,720);
  await menu('export');
  const control=page.getByRole('checkbox',{name:'分层导出回声'});
  assert.equal(await control.isChecked(),false);
  await control.check();await settle();
  const popup=page.getByRole('dialog',{name:'导出'});
  assert.match(await popup.innerText(),/同格重叠另加层/);
  assert.equal(await popup.evaluate(el=>[el,...el.querySelectorAll('.modal-body,label')].every(v=>v.scrollWidth<=v.clientWidth+1)),true);
  await page.keyboard.press('Escape');await settle();
  const indices=[0,1,1,2];
  const wire=indices.flatMap(t=>[0,1,2,3].map(tap=>[t+tap,[100,50,150,50][tap],t]));
  for(let i=0;i<23;i++)wire.push([8,100,8]);
  // Compact onsets are ordered by onset and pitch. Note 66 (t=0)
  // precedes note 67 (t=1), then note 69 (t=2).
  const expected=wire.sort((a,b)=>a[0]-b[0]||a[2]-b[2]).map(row=>row[1]);
  const midi=await exportFile('mid');
  assert.equal(midi.notes.filter(n=>n.on).length,27);
  await exportFile('nbs','bpm-7.5',expected,false);
  const compact=read(await readLastExport());
  await exportFile('nbs','bpm-7.5',undefined,true);
  const bytes=await readLastExport(),split=read(bytes),rows=split.layers.all;
  assert.equal(rows.length,31);
  assert.deepEqual(rows.slice(0,8).map(l=>l.name),['Dry','Echo 1','Echo 2','Echo 3'].flatMap(name=>[name+' - Lead',name+' [2] - Lead']));
  assert.deepEqual(rows.slice(0,8).map(l=>[l.volume,l.stereo]),[
    [100,0],[100,0],[40,-100],[40,-100],[20,100],[20,100],[10,-100],[10,-100],
  ]);
  assert.deepEqual(rows.slice(0,8).map(l=>l.notes.getTicks),[
    [0,1,2],[1],[1,2,3],[2],[2,3,4],[3],[3,4,5],[4],
  ]);
  assert.deepEqual(sound(split),sound(compact));
  assert.equal(sound(split).length,39);
  assert.deepEqual(clean((await snapshot()).parsed),clean(base.parsed));
  if(process.env.NEONBS_ECHO_SAMPLE)await writeFile(process.env.NEONBS_ECHO_SAMPLE,bytes,{flag:'wx'});
  console.log('PASS opt-in resets; 24 tracks, 27 dry MIDI starts, 39 NBS notes in 31 rows and identical effective expressions');
  const untouched=await queueLastExport();
  await page.getByRole('menuitem',{name:'文件',exact:true}).click();
  await page.getByRole('menuitem',{name:'按网格导入 NBS…',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'按网格导入 NBS'});
  await dialog.getByLabel('源谱每拍格数').selectOption('8');
  await dialog.getByRole('checkbox',{name:'保留原始分层'}).check();
  await dialog.getByRole('button',{name:'导入工程',exact:true}).click();await settle();
  const restored=await snapshot();await untouched();
  assert.deepEqual(restored.parsed.tracks.map(t=>t.name),rows.map(l=>l.name));
  assert.equal(restored.parsed.patterns.flatMap(pat=>pat.notes).length,39);
  assert.equal(restored.parsed.tracks.some(t=>t.delay),false);
  page=await reopen(restored.file);
  assert.deepEqual(clean((await snapshot()).parsed),clean(restored.parsed));
  const id=restored.parsed.regions[4].id;
  await page.locator('[data-testid=region][data-region-id="'+id+'"]').click({position:{x:12,y:14}});
  await page.keyboard.press('Delete');await settle();
  const changed=(await snapshot()).parsed;
  assert.deepEqual(changed.regions,restored.parsed.regions.filter(r=>r.id!==id));
  await menu('undo');
  assert.deepEqual(clean((await snapshot()).parsed),clean(restored.parsed));
  await untouched();
  console.log('PASS original layer names/order survive editable reimport and NBSX reopen, delete just one Echo 2 lane, undo');
});
