// Local production renderer, real file IPC and independently parsed exports.
// Only the file chooser destination is substituted. No existing profile or
// project is read or edited. Never close another process's windows.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import midiFile from 'midi-file';
import { _electron as electron } from 'playwright';

export const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
export const note = (id, tick, midi, duration=240) => ({id, tick, midi, duration, velocity:.8, pan:0, detune:0, height:0});
export function makeProject(count=24) {
  const now=new Date().toISOString(), ppq=960;
  const tracks=Array.from({length:count},(_,i)=>({
    id:'t'+i,name:'Voice '+i,color:['#d87646','#577bd1','#cc4488'][i%3],instrumentId:'harp',
    volume:1,pan:0,muted:false,solo:false,locked:false,
  }));
  return {
    format:'nbsx', version:2, id:'core-edit-qa', name:'Core editing', author:'', description:'',
    createdAt:now,modifiedAt:now,ppq,tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
    tracks,assets:[],instruments:[{id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',
      nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
    patterns:tracks.map((t,i)=>({id:'p'+i,name:t.name,length:4*ppq,notes:[note('n'+i,ppq,54+i%24)]})),
    regions:tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'p'+i,start:0,length:4*ppq,offset:0,loop:false})),
    audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:.4,directional:false,mode:'vanilla'},
  };
}
async function written(file,decode=x=>x) {
  for(let attempt=0;;attempt++) {
    try { return decode(await readFile(file)); }
    catch(error) { if(attempt>=90)throw error; await new Promise(r=>setTimeout(r,75)); }
  }
}
export async function desktop(sample, test) {
  const root=await mkdtemp(path.join(os.tmpdir(),'neonbs-edit-'));
  const file=path.join(root,'test.nbsx');
  await writeFile(file,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(sample))}));
  let app, page, index=0;
  const errors=[];
  const close=async()=>{
    if(!app)return;
    const current=app;app=undefined;
    await current.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});
    await current.close();
  };
  const launch=async filename=>{
    await close();
    const profile=await mkdtemp(path.join(root,'profile-'));
    const env={...process.env,NBSX_TEST_USER_DATA:profile};
    delete env.ELECTRON_RUN_AS_NODE;delete env.NBSX_DEV_URL;
    app=await electron.launch({args:['.','--mute-audio','--user-data-dir='+profile,filename],env});
    assert.equal(path.resolve(await app.evaluate(({app})=>app.getPath('userData'))),path.resolve(profile));
    page=await app.firstWindow();
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(e.message));page.on('crash',()=>errors.push('renderer crash'));
    await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.unmaximize();w.setContentSize(1480,940);});
    await page.locator('[data-testid=track-header]').first().waitFor();
    assert.equal(page.url(),'nbsx://app/index.html');
    await settle();
    return page;
  };
  const settle=async()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const menu=async cmd=>{await app.evaluate(({BrowserWindow},cmd)=>BrowserWindow.getAllWindows()[0].webContents.send('menu',cmd),cmd);await settle();};
  const key=async chord=>{await page.keyboard.press(chord);await settle();};
  const button=name=>page.getByRole('button',{name,exact:true});
  const toFile=async ext=>{
    const file=path.join(root,'actual-'+ ++index +'.'+ext);
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);
    return file;
  };
  const snapshot=async()=>{
    const file=await toFile('nbsx');await menu('save-as');
    const parsed=await written(file,bytes=>JSON.parse(strFromU8(unzipSync(bytes)['project.json'])));
    await settle();return {file,parsed};
  };
  let lastExport;
  const queueLastExport=async()=>{
    // Simulate only the OS chooser. Import still crosses the actual app IPC.
    assert.ok(lastExport);const original=lastExport,bytes=await readFile(original);
    await app.evaluate(({dialog},file)=>{
      const prior=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{dialog.showOpenDialog=prior;return {canceled:false,filePaths:[file]};};
    },original);
    return async()=>assert.deepEqual(await readFile(original),bytes);
  };
  const exportFile=async (format,nbsPreset='bpm-7.5',expectedNbsPans,checkEchoLayers,inspectReports)=>{
    const output=await toFile(format);await menu('export');
    await page.locator('.export-formats button').filter({hasText:format==='mid'?'标准 MIDI':'Note Block Studio'}).click();
    if(format==='nbs'){
      await page.getByLabel('NBS 导出版本').selectOption('5');
      await page.getByLabel('NBS TPS 换算预设').selectOption(nbsPreset);
      if(checkEchoLayers!==undefined){
        const checkbox=page.getByRole('checkbox',{name:'分层导出回声'});
        assert.equal(await checkbox.isChecked(),false);
        if(checkEchoLayers)await checkbox.check();
      }
    }
    await button('导出文件…').click();
    const bytes=await written(output);lastExport=output;await settle();
    if(inspectReports)await inspectReports(await page.locator('.export-report').allTextContents());
    if(await page.locator('.export-formats').isVisible()) await key('Escape');
    return format==='mid'?decodeMidi(bytes):decodeNbs(bytes,expectedNbsPans);
  };
  try {
    await launch(file);
    const windowSize=async(width,height,scale=1)=>{
      await app.evaluate(({BrowserWindow},[w,h,scale])=>{
        const win=BrowserWindow.getAllWindows()[0];win.setSize(w,h,false);win.webContents.setZoomFactor(scale);
      },[width,height,scale]);
      await settle();
      return page.evaluate(()=>[innerWidth,innerHeight]);
    };
    await test({page,settle,key,menu,button,snapshot,exportFile,queueLastExport,readLastExport:()=>readFile(lastExport),reopen:launch,windowSize});
    assert.deepEqual(errors,[]);
  } finally { await close(); }
}
function decodeMidi(bytes) {
  const midi=midiFile.parseMidi(bytes);
  const notes=[],tempos=[],meters=[],names=[];
  for(const track of midi.tracks) {
    let tick=0,name='';
    for(const e of track) {
      tick+=e.deltaTime;
      if(e.type==='trackName')name=e.text;
      if(e.type==='setTempo')tempos.push([tick,e.microsecondsPerBeat /1e6/midi.header.ticksPerBeat]);
      if(e.type==='timeSignature')meters.push([tick,e.numerator,e.denominator]);
      if(e.type==='marker')names.push([tick,e.text]);
      if(e.type==='noteOn'||e.type==='noteOff')notes.push({name,tick,on:e.type==='noteOn',midi:e.noteNumber,velocity:e.velocity});
    }
  }
  return {notes,tempos,meters,names,ppq:midi.header.ticksPerBeat,wireTracks:midi.tracks};
}
function decodeNbs(data,expectedPans) {
  let i=0;
  const word=()=>{const n=data.readUInt16LE(i);i+=2;return n;};
  const str=()=>{const n=data.readInt32LE(i);i+=4;const s=data.subarray(i,i+n).toString();i+=n;return s;};
  assert.equal(word(),0);assert.equal(data[i++],5);const builtin=data[i++];i+=4;
  for(let k=0;k<4;k++)str();
  const rate=word()/100;i+=23;str();i+=4;
  let tick=-1;
  const notes=[],tempos=[];
  for(let dt=word();dt;dt=word()) {
    tick+=dt;
    for(let dl=word();dl;dl=word()){
      const instrument=data[i++],midi=data[i++]+21,velocity=data[i++],pan=data[i++],pitch=word();
      // Synthetic projects use only built-ins. The sole custom layer, if
      // present, is OpenNBS Tempo Changer (fine pitch = 15 * ticks/sec).
      if(instrument===builtin){assert.ok(pitch>0);tempos.push([tick,15/pitch]);continue;}
      assert.ok(instrument<builtin);assert.equal(pan,expectedPans ? expectedPans[notes.length] : 100);assert.equal(pitch,0);
      notes.push({tick,midi,velocity,instrument});
    }
  }
  if(expectedPans)assert.equal(notes.length,expectedPans.length);
  return {notes,tempos,rate};
}
export function seconds(at,tempos,defaultDuration=0){
  let last=0,rate=defaultDuration,sum=0;
  for(const [tick,value] of tempos) {
    if(tick>at)break;
    sum+=(tick-last)*rate;rate=value;last=tick;
  }
  return sum+(at-last)*rate;
}
const sorted=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
export async function verifyExports(exportFile,expected,tempos=[[0,.5/960]],meters=[[0,4,4]]) {
  const midi=await exportFile('mid'), nbs=await exportFile('nbs');
  assert.equal(midi.ppq,960);assert.equal(nbs.rate,16);assert.deepEqual(midi.meters,meters);
  assert.ok(nbs.notes.every(n=>n.instrument===0),'non-drum fixtures must remain harp');
  assert.deepEqual(sorted(midi.notes.map(n=>[n.name,n.tick,n.on,n.midi,n.velocity])),
    sorted(expected.flatMap(({track,tick,midi,duration=240})=>[
      ['Voice '+track,tick,true,midi,102],['Voice '+track,tick+duration,false,midi,0]
    ])));
  assert.deepEqual(sorted(nbs.notes.map(n=>[n.tick,n.midi,n.velocity])),
    sorted(expected.map(n=>[Math.floor(n.tick/120),n.midi,80])));
  for(const n of expected) {
    const target=seconds(n.tick,tempos);
    assert.ok(Math.abs(seconds(n.tick,midi.tempos)-target)<.00002,'MIDI attack drift at '+n.tick);
    assert.ok(Math.abs(seconds(Math.floor(n.tick/120),nbs.tempos,1/nbs.rate)-target)<.00002,'NBS attack drift at '+n.tick);
  }
  console.log('PASS independently decoded MIDI + NBS v5: '+expected.length+' timed attacks; '+midi.tempos.length+' MIDI tempo events, '+nbs.tempos.length+' NBS tempo events');
  return {midi,nbs};
}
