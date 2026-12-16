import assert from 'node:assert/strict';
import { fromArrayBuffer } from '@nbsjs/core';
import { desktop, makeProject, note } from './core-edit-harness.mjs';

const p=makeProject(24),q=p.ppq;
p.name='Original tempo row retention';
p.tempos=[{tick:0,bpm:120},{tick:q,bpm:150},{tick:2*q,bpm:90}];
p.patterns[0].notes=[note('first',0,66,120),note('later',q*3,67,120)];
p.tracks[1].name='Tempo Changer';
p.patterns[1].notes=[];
const rows=bytes=>fromArrayBuffer(Uint8Array.from(bytes).buffer).layers.all.map(l=>({
  name:l.name,events:l.notes.getTicks.map(t=>[t,l.notes.all[t].instrument,l.notes.all[t].key,l.notes.all[t].pitch]),
}));
await desktop(p,async({snapshot,reopen,page,settle,exportFile,readLastExport,queueLastExport})=>{
  const base=await exportFile('nbs','bpm-7.5');
  const first=rows(await readLastExport());
  assert.equal(first.length,25);assert.equal(base.notes.length,24);
  assert.deepEqual(first[0].events.map(e=>[e[0],e[3]]),[[0,240],[8,300],[16,180]]);
  assert.deepEqual(first[2],{name:'Tempo Changer',events:[]});
  for(let round=1;round<=2;round++){
    const untouched=await queueLastExport();
    await page.getByRole('menuitem',{name:'文件',exact:true}).click();
    await page.getByRole('menuitem',{name:'按网格导入 NBS…',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'按网格导入 NBS'});
    await dialog.getByLabel('源谱每拍格数').selectOption('8');
    await dialog.getByRole('checkbox',{name:'保留原始分层'}).check();
    await dialog.getByRole('button',{name:'导入工程',exact:true}).click();await settle();
    const saved=await snapshot();
    assert.equal(saved.parsed.tracks.length,25);
    assert.deepEqual(saved.parsed.tempos.map(t=>[t.tick/saved.parsed.ppq,t.bpm]),[[0,120],[1,150],[2,90]]);
    page=await reopen(saved.file);
    const next=await exportFile('nbs','bpm-7.5');
    assert.deepEqual(next,base);
    assert.deepEqual(rows(await readLastExport()),first);
    await untouched();
    console.log('PASS round '+round+': 25 rows in and out, no phantom control row; same-name blank lane, three tempos and 24 music events retained');
  }
  const midi=await exportFile('mid');
  assert.equal(midi.notes.filter(n=>n.on).length,24);
});
