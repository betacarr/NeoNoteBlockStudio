// Production renderer + Electron file IPC. Only file chooser destinations are stubbed.
// Ctrl/Cmd clicks and actual keyboard, export dialog and binary parsing exercise user flows.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import midiFile from 'midi-file';
import { _electron as electron } from 'playwright';

const base = await mkdtemp(path.join(os.tmpdir(), 'neo-roll-clipboard-'));
const filename = path.join(base, 'Palette.nbsx');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const now = new Date().toISOString();
const tracks = Array.from({length:24}, (_,i) => ({
  id:'t'+i,name:'Voice '+i,color:['#d87646','#577bd1','#cc4488'][i%3],instrumentId:'harp',
  volume:1,pan:0,muted:false,solo:false,locked:i===7,
}));
const project = {
  format:'nbsx',version:2,id:'roll-test',name:'Palette',author:'',description:'',
  createdAt:now,modifiedAt:now,ppq:960,tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
  tracks,assets:[],instruments:[{id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',
    nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
  arrangementTrackGroups:[{id:'folded',name:'Hidden',collapsed:true,trackIds:['t17','t18','t19']}],
  patterns:tracks.map((t,i)=>({id:'p'+i,name:t.name,length:i===9?1920:15360,notes:[
    {id:'n'+i,tick:[350,2060,7800][i]??480,duration:[400,500][i]??240,
      midi:[60,67,72][i]??54+i%24,velocity:[.4,.65][i]??.75,pan:[-.1,.25][i]??0,detune:0,height:0},
  ]})),
  regions:tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'p'+(i===18?6:i),start:[0,1920,960][i]??(i*240),
    length:i===9?5760:11520,offset:[120,960,360][i]??(i===9?240:0),loop:i===9})),
  audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:.4,directional:false,mode:'vanilla'},
};
for (const [index, tick] of [[0,0],[1,13000]]) {
  project.patterns[index].notes.push({...project.patterns[index].notes[0],tick,id:'cropped-'+index});
}
await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(project))}));

const readProject = async file => JSON.parse(strFromU8(unzipSync(await readFile(file))['project.json']));
const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const menu = cmd => app.evaluate(({BrowserWindow},cmd)=>BrowserWindow.getAllWindows()[0].webContents.send('menu',cmd),cmd);
const button = name => page.getByRole('button',{name,exact:true});
const roll = () => page.locator('.piano-viewport canvas');
const target = () => page.getByLabel('钢琴卷帘写入片段');
const revision = () => page.locator('.studio').getAttribute('data-revision');
const key = async chord => { await page.keyboard.press(chord); await settle(); };
const undo = () => key(mod+'+z');
const redo = async () => { await menu('redo'); await settle(); };
const errors=[];
let app, page, logFile, saveIndex=0, stage='launch';
async function close() {
  if (!app) return;
  const instance=app; app=undefined;
  await instance.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});
  await instance.close().catch(()=>{});
}
async function start(file) {
  const profile = await mkdtemp(path.join(base,'profile-'));
  logFile=path.join(profile,'logs','runtime.log');
  const env={...process.env,NBSX_TEST_USER_DATA:profile};
  delete env.ELECTRON_RUN_AS_NODE; delete env.NBSX_DEV_URL;
  app=await electron.launch({args:['.','--mute-audio','--user-data-dir='+profile,file],env});
  assert.equal(path.resolve(await app.evaluate(({app})=>app.getPath('userData'))),path.resolve(profile));
  page=await app.firstWindow();
  page.setDefaultTimeout(8500);page.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.unmaximize();w.setContentSize(1480,940);});
  await page.locator('[data-testid=region][data-region-id=r0]').waitFor();
  assert.equal(page.url(),'nbsx://app/index.html');
}
async function verifyPreview() {
  // Mute the test process at the output device, not in its Web Audio graph.
  // A loaded file count alone does not prove a usable preview bank.
  await button('播放').click();
  const events=await readSaved(logFile,async file=>{
    const records=(await readFile(file,'utf8')).trim().split(/\r?\n/).map(line=>JSON.parse(line));
    const record=key=>records.find(x=>x.event===key)?.fields;
    assert.ok(!record('audio.preview.failed')&&!record('audio.play.failed'));
    const ready=record('audio.preview.ready'), signal=record('audio.output.signal');
    assert.equal(ready?.loadedSamples,20);
    assert.ok(record('audio.play.started') && signal?.peak>0 && signal.signalTracks>=1);
    return {ready,signal};
  });
  await button('停止并回到起点').click();
  console.log('PASS muted real-time preview: '+events.ready.loadedSamples+' decoded samples, master peak '+events.signal.peak);
}
async function toFile(name) {
  const file=path.join(base,name);
  await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);
  return file;
}
async function readSaved(file,operation) {
  for(let i=0;i<65;i++) {
    await page.waitForTimeout(75);
    try{return await operation(file);}catch(e){if(i===64)throw e;}
  }
}
async function snapshot(label) {
  const file=await toFile(++saveIndex+'-'+label+'.nbsx');
  await menu('save-as');
  const parsed=await readSaved(file, readProject);
  await settle();
  return {file,parsed};
}
const choose = async (i,shift=false) => {
  const clip=page.locator('[data-testid=region][data-region-id=r'+i+']');
  await clip.click({modifiers:shift?['Shift']:[],position:{x:12,y:17}});
};
async function anchor(t,m) {
  return roll().evaluate((el,[t,m])=>{
    const d=el.dataset,r=el.getBoundingClientRect();
    return {x:r.x+Number(d.keyboardWidth)+t*Number(d.zoom)/960-Number(d.scrollX),
      y:r.y+42+(127.5-m)*Number(d.rowHeight)-Number(d.scrollY),top:r.y,bottom:r.bottom,
      zoom:Number(d.zoom)};
  },[t,m]);
}
async function selectPair() {
  const a=await anchor(230,60), b=await anchor(3020,67);
  await page.keyboard.down(mod);
  await page.mouse.move(a.x-4,b.y-6);
  await page.mouse.down();
  await page.mouse.move(b.x+12,a.y+6,{steps:7});
  await page.mouse.up();
  await page.keyboard.up(mod);
  await settle();
}
async function seek(t) {
  const pos=await anchor(t,60);
  await page.mouse.click(pos.x,pos.top+12);
  await settle();
}
const controls = p => p.patterns.map(pt=>pt.notes);
const scoped = p => ({patterns:p.patterns,groups:p.arrangementTrackGroups,regions:p.regions,tracks:p.tracks,ppq:p.ppq});
const sorted = rows => rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
function expected(p) {
  const out=[];
  for(const r of p.regions) {
    const pt=p.patterns.find(pt=>pt.id===r.patternId);
    for(const n of pt.notes) {
      for(let at=r.start+n.tick-r.offset;at<r.start+r.length;at+=pt.length) {
        if(at>=r.start)out.push({at,track:r.trackId,midi:n.midi,duration:n.duration,v:n.velocity,pan:n.pan});
        if(!r.loop)break;
      }
    }
  }
  return out;
}
function verifyMidi(bytes,notes) {
  const midi=midiFile.parseMidi(bytes);assert.equal(midi.header.ticksPerBeat,960);
  const events=[];
  for (const track of midi.tracks) {
    let tick=0, name='';
    for(const e of track) {
      tick+=e.deltaTime;
      if(e.type==='trackName')name=e.text;
      if(e.type==='noteOn'||e.type==='noteOff')events.push([name,tick,e.type,e.noteNumber,e.velocity]);
    }
  }
  const want=notes.flatMap(n=>{
    const name='Voice '+n.track.slice(1);
    return [[name,n.at,'noteOn',n.midi,Math.round(n.v*127)],[name,n.at+n.duration,'noteOff',n.midi,0]];
  });
  assert.deepEqual(sorted(events),sorted(want));
}
function verifyNbs(data,notes) {
  let i=0;const word=()=>{const x=data.readUInt16LE(i);i+=2;return x;};
  const str=()=>{const size=data.readInt32LE(i);i+=4+size;};
  assert.equal(word(),0);assert.equal(data[i++],5);i+=5;
  for(let k=0;k<4;k++)str();
  assert.equal(word(),1600);i+=23;str();i+=4;
  let tick=-1;const events=[];
  for(let dt=word();dt;dt=word()) {
    tick+=dt;
    for(let dl=word();dl;dl=word()){
      const instrument=data[i++],pitch=data[i++]+21,v=data[i++],pan=data[i++];
      events.push([tick,pitch,v,pan,instrument,word()]);
    }
  }
  assert.deepEqual(sorted(events),sorted(notes.map(n=>[Math.floor(n.at/120),n.midi,Math.round(100*n.v),Math.round((1+n.pan)*100),0,0])));
}
async function exportFile(format,notes) {
  const file=await toFile('actual.'+format);
  await menu('export');
  await page.locator('.export-formats button').filter({hasText:format==='mid'?'标准 MIDI':'Note Block Studio'}).click();
  if(format==='nbs'){
    await page.getByLabel('NBS 导出版本').selectOption('5');
    await page.getByLabel('NBS TPS 换算预设').selectOption('bpm-7.5');
  }
  await button('导出文件…').click();
  const bytes=await readSaved(file,readFile);
  if(format==='mid')verifyMidi(bytes,notes);else verifyNbs(bytes,notes);
  await settle();
  if(await page.locator('.export-formats').isVisible())await key('Escape');
  console.log('PASS '+format+': '+notes.length+' independently decoded onsets and velocities, '+bytes.length+' bytes');
}

try {
  await start(filename);
  stage='select regions and focus';
  await choose(0); await choose(1,true); await choose(2,true);
  assert.equal(await target().inputValue(),'r2');
  await key(mod+'+c'); // keep arrangement clipboard separate
  await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  await settle(); await roll().focus();
  const baseRev=await revision();
  assert.equal(await roll().getAttribute('data-roll-notes'),'3');
  await key(mod+'+v');assert.equal(await revision(),baseRev);
  stage='fit selection and all';
  await selectPair();
  const full=await anchor(230,60);
  await button('显示所选音符').click();await settle();
  assert.ok((await anchor(230,60)).zoom>full.zoom);
  await button('显示全部音符').click();await settle();
  assert.ok(Math.abs((await anchor(230,60)).zoom-full.zoom)<.01);
  assert.equal(await revision(),baseRev);
  await roll().focus();
  stage='quantize';
  await button('量化选中音符').click();await settle();
  const quantized=(await snapshot('quantize')).parsed;
  const wantQ=structuredClone(project);
  wantQ.patterns[0].notes[0].tick=360;
  wantQ.patterns[1].notes[0].tick=2160;
  assert.deepEqual(controls(quantized),controls(wantQ));
  await undo();
  stage='velocity lane';
  const finger=await anchor(230,60);
  await page.mouse.move(finger.x+2,finger.bottom-30);await page.mouse.down();
  await page.mouse.move(finger.x+2,finger.bottom-44,{steps:5});await page.mouse.up();
  const gain=(await snapshot('velocity')).parsed;
  const wantV=structuredClone(project);
  wantV.patterns[0].notes[0].velocity=.65; wantV.patterns[1].notes[0].velocity=.90;
  assert.deepEqual(controls(gain),controls(wantV));
  await undo();
  console.log('PASS crop-aware marquee, selection/all fit, quantize retained length, +25% relative velocity, undo');
  stage='batch inspector';
  const amount=page.getByLabel('所选音符力度数值');
  await page.getByLabel('力度调整方式').selectOption('absolute');
  await amount.fill('53');
  await button('应用力度').click();await settle();
  const absolute=structuredClone(project);
  absolute.patterns[0].notes[0].velocity=.53; absolute.patterns[1].notes[0].velocity=.53;
  assert.deepEqual(controls((await snapshot('absolute')).parsed),controls(absolute));
  await undo();
  await page.getByLabel('力度调整方式').selectOption('relative');
  await amount.fill('80');
  assert.match(await page.locator('.roll-batch p[aria-live]').innerText(),/已达边界/);
  await button('应用力度').click();await settle();
  const capped=structuredClone(project);
  capped.patterns[0].notes[0].velocity=.75; capped.patterns[1].notes[0].velocity=1;
  assert.deepEqual(controls((await snapshot('relative')).parsed),controls(capped));
  await undo();
  await page.locator('.roll-batch summary').click();
  await page.getByLabel('量化强度').fill('50');
  await page.getByLabel('量化摇摆').fill('60');
  await page.locator('.roll-batch').screenshot({path:path.join(base,'inspector.png')});
  await button('应用选择性量化').click();await settle();
  const shifted=structuredClone(project);
  shifted.patterns[0].notes[0].tick=379; shifted.patterns[1].notes[0].tick=1990;
  assert.deepEqual(controls((await snapshot('swing')).parsed),controls(shifted));
  await undo();
  assert.deepEqual(controls((await snapshot('undo-swing')).parsed),controls(project));
  console.log('PASS inspector exact velocity set, bounded relative moves, 50% strength + 60% swing, one undo');
  stage='cut and undo';
  await key(mod+'+x');
  const cut=(await snapshot('cut')).parsed;
  const wantCut=structuredClone(project);
  wantCut.patterns[0].notes.shift();wantCut.patterns[1].notes.shift();
  assert.deepEqual(controls(cut),controls(wantCut));
  await undo();
  assert.deepEqual(controls((await snapshot('undo-cut')).parsed),controls(project));
  await redo();assert.deepEqual(controls((await snapshot('redo-cut')).parsed),controls(wantCut));
  await undo();
  stage='paste bounds';
  await roll().focus();
  await key(mod+'+c');
  const unchanged=await revision();
  await seek(480);await key(mod+'+v'); // before r2
  assert.equal(await revision(),unchanged);
  await seek(9840);await key(mod+'+v'); // second onset after r2
  assert.equal(await revision(),unchanged);
  stage='paste and independent reselection';
  await seek(4320);
  await target().selectOption('r0'); await settle();
  await key(mod+'+v');
  const alternate=(await snapshot('alternate-target')).parsed;
  const alt=structuredClone(project);
  alt.patterns[0].notes.push(...[4440,7230].map((tick,i)=>({...project.patterns[i].notes[0],id:alternate.patterns[0].notes[2+i]?.id,tick})));
  assert.deepEqual(controls(alternate),controls(alt));
  await undo();
  await target().selectOption('r2'); await settle();
  await key(mod+'+v');
  const pasted=(await snapshot('paste')).parsed;
  const destination=pasted.patterns[2].notes;
  assert.equal(destination.length,3);
  const ids=destination.slice(1).map(n=>n.id);
  assert.ok(ids.every(id=>id&&!id.startsWith('roll:')));
  assert.equal(new Set(pasted.patterns.flatMap(pt=>pt.notes.map(n=>n.id))).size,pasted.patterns.reduce((k,p)=>k+p.notes.length,0));
  const want=structuredClone(project);
  want.patterns[2].notes.push(...ids.map((id,i)=>({...project.patterns[i].notes[0],id,tick:[3720,6510][i]})));
  assert.deepEqual(controls(pasted),controls(want));
  await key('ArrowUp');
  const raised=structuredClone(want);
  raised.patterns[2].notes.slice(1).forEach(n=>n.midi++);
  assert.deepEqual(controls((await snapshot('pasted-selection')).parsed),controls(raised));
  await undo();await undo();
  assert.deepEqual(controls((await snapshot('undo-paste')).parsed),controls(project));
  await redo();
  const redone=await snapshot('redo-paste');
  assert.deepEqual(scoped(redone.parsed),scoped(pasted));
  console.log('PASS cross-clip cut/copy/paste, invalid boundary rejected, 2 new source IDs, undo + redo exact');
  stage='reopen and export';
  await close();await start(redone.file);
  const reopened=(await snapshot('reopened')).parsed;
  assert.deepEqual(scoped(reopened),scoped(redone.parsed));
  stage='real-time preview sample bank and output signal';
  await verifyPreview();
  stage='export';
  const notes=expected(want);
  await exportFile('mid',notes);
  await exportFile('nbs',notes);
  stage='whole project visible only';
  await choose(0);await key(mod+'+a');await key(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  await settle();
  assert.equal(await roll().getAttribute('data-roll-regions'),'20'); // 24 - 3 folded - 1 locked
  const available=await target().locator('option').evaluateAll(es=>es.map(e=>e.value));
  assert.deepEqual(available,project.regions.filter(r=>!['r7','r17','r18','r19'].includes(r.id)).map(r=>r.id));
  await roll().focus();await key(mod+'+a');await key(mod+'+c');
  const unchangedAll=await revision();
  await key(mod+'+x');assert.equal(await revision(),unchangedAll); // includes linked/loop source
  for(const id of ['r9','r6']){
    await target().selectOption(id);await roll().focus();await key(mod+'+v');
    assert.equal(await revision(),unchangedAll);
  }
  await key(mod+'+a');await key('ArrowUp');
  const raisedAll=structuredClone(want);
  for(let i=0;i<tracks.length;i++)if(![6,7,17,18,19].includes(i))for(const n of raisedAll.patterns[i].notes)if(!n.id.startsWith('cropped-'))n.midi++;
  assert.deepEqual(controls((await snapshot('full-edit')).parsed),controls(raisedAll));
  await undo();
  assert.deepEqual(controls((await snapshot('restored')).parsed),controls(want));
  console.log('PASS actual restart and save; visible-only Ctrl/Cmd+A, folded + locked tracks + hidden alias protected; 3 loop occurrences edited once');
  assert.deepEqual(errors,[]);
  console.log('PASS production 24 tracks : '+base);
} catch (err) {
  console.error('FAIL at '+stage, errors);
  if(page)console.error(await page.evaluate(()=>({selection:document.querySelector('.multi-roll-target select')?.value,roll:{...document.querySelector('.piano-viewport canvas')?.dataset},tail:document.body.innerText.slice(-480)})).catch(()=>null));
  throw err;
} finally { await close(); }
