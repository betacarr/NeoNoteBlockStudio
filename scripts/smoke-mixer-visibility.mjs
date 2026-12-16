// Real production Electron: visible selection vs intentional scroll away.
// No shared profile, no selection injection; only the save-as destination is stubbed.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {strToU8,strFromU8,zipSync,unzipSync} from 'fflate';
import {_electron as electron} from 'playwright';

const base=await mkdtemp(path.join(os.tmpdir(),'neonbs-verify-'));
const profile=await mkdtemp(path.join(base,'profile-')), file=path.join(base,'scope.nbsx');
const now=new Date().toISOString(), instrument={id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'};
const tracks=Array.from({length:24},(_,i)=>({id:'t'+i,name:'Voice '+i,color:['#428dda','#bd5265','#df8f3d'][i%3],instrumentId:i===1?'bell':'harp',volume:1,pan:0,muted:false,solo:false,locked:false}));
const project={format:'nbsx',version:2,id:'scope-check',name:'UI-scope',author:'',description:'',createdAt:now,modifiedAt:now,ppq:960,
 tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],instruments:[instrument,{...instrument,id:'bell',name:'Bell',englishName:'Bell',nbsIndex:7,sound:'minecraft:block.note_block.bell'}],
 tracks,patterns:tracks.map((t,i)=>({id:'p'+i,name:'Phrase '+i,length:3840,notes:[{id:'n'+i,tick:240,midi:54+i,duration:240,velocity:.75,pan:0,detune:0,height:0}]})),
 regions:tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'p'+i,start:0,length:3840,offset:0,loop:false})),assets:[],
 audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:.4,directional:false,mode:'vanilla'}};
await writeFile(file,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(project))}));
const env={...process.env,NBSX_TEST_USER_DATA:profile};delete env.NBSX_DEV_URL;delete env.ELECTRON_RUN_AS_NODE;
let app,page; const errors=[];
const wait=async ms=>page.waitForTimeout(ms);
const state=async(label,inspect=false)=>{
 const obs=await page.evaluate(inspect=>{
  const q=s=>document.querySelector(s),rect=e=>e?.getBoundingClientRect(),a=q('.arrangement-scroll'),h=q('.track-header-list'),t=q('[data-testid=track-header].active'),row=rect(t),view=rect(a);
  return {
   selection:[...document.querySelectorAll('.arrangement-lane .region.selected')].map(n=>n.dataset.regionId),
   issue:q('.arrangement-issue-message')?.innerText,active:t?.dataset.trackId||null,
   focused:document.activeElement?.tagName,rev:q('.studio')?.dataset.revision,
   x:a.scrollLeft, y:a.scrollTop,headY:h.scrollTop,height:a.clientHeight,visible:row?row.top>=view.top+25&&row.bottom<=view.top+a.clientHeight+1:null,
   rowBottom:row&&Math.round(row.bottom-view.top),mixer:!!q('.mixer-console'),
   ...(inspect?{heading:q('.arrangement-heading')?.innerText.slice(0,230),hint:q('footer')?.innerText.slice(0,120),activeDesc:t?.innerText.slice(0,80)}:{})
  }
 },inspect);
 if (process.env.NEONBS_VERBOSE_SMOKE) console.log(label,JSON.stringify(obs));return obs;
};
const region=i=>page.locator('[data-region-id="r'+i+'"]');
const choose=async(i,extra=false)=>{await region(i).click({position:{x:19,y:17},modifiers:extra?['Shift']:[]});await wait(120)};
const snap=async name=>{
 const filename=path.join(base,name+'.nbsx');
 await app.evaluate(({dialog,BrowserWindow},filename)=>{
  dialog.showSaveDialog=async()=>({canceled:false,filePath:filename});
  BrowserWindow.getAllWindows()[0].webContents.send('menu','save-as');
 },filename);
 for(let i=0;i<70;i++){await wait(50);try{return JSON.parse(strFromU8(unzipSync(await readFile(filename))['project.json']))}catch(e){if(i===69)throw e}}
};
const capture=async name=>page.locator('.arrangement').screenshot({path:path.join(base,name+'.png')});
const changeMixer=async()=>{await page.locator('footer button').filter({hasText:/混音器/}).click();await wait(385)};
const validateIntegrity=async name=>{
 const p=await snap(name);
 assert.deepEqual(p.tracks,project.tracks);
 assert.deepEqual(p.regions,project.regions);
 assert.deepEqual(p.patterns,project.patterns);
};
try{
 console.log('Folder',base);
 app=await electron.launch({args:['.','--mute-audio','--user-data-dir='+profile,file],env});
 page=await app.firstWindow();page.setDefaultTimeout(5200);
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.unmaximize();w.setContentSize(1360,900)});
 page.on('pageerror',e=>errors.push(e.message));
 await region(0).waitFor();await wait(420);assert.equal(page.url(),'nbsx://app/index.html');
 assert.equal(path.resolve(await app.evaluate(({app})=>app.getPath('userData'))),path.resolve(profile));
 const initial=await state('before-mixer',true);
 if(initial.mixer) await changeMixer();
 for (const [i,width,height] of [[0,1360,900],[1,1220,800],[2,1500,1040]]){
  await app.evaluate(({BrowserWindow},[width,height])=>{BrowserWindow.getAllWindows()[0].setContentSize(width,height)},[width,height]);
  await wait(400);
  await choose(0);
  const before=await state('before-view-'+i);
  if (i===0) {
   await changeMixer();
   const alreadyFits=await state('still-in-view');
   assert.equal(alreadyFits.visible,true);
   assert.equal(alreadyFits.y,before.y,'No extra movement if the selection already fits');
   await changeMixer();
  }
  const last=Math.max(1,Math.min(22,Math.floor((before.height-26)/52)-1));
  await choose(last);
  const target=await state('before-shrink-'+i);
  assert.equal(target.visible,true);
  assert.equal(target.active,'t'+last);
  await capture('before-shrink-'+i);
  await changeMixer();
  const shrink=await state('after-shrink-'+i,true);
  await capture('after-shrink-'+i);
  assert.ok(shrink.height<target.height && shrink.height<target.rowBottom);
  assert.equal(shrink.active,target.active);
  assert.equal(shrink.visible,true,'Opening mixer must keep a previously fully visible selected track on screen');
  assert.equal(shrink.y,target.y+target.rowBottom-shrink.height,'only reveal clipped pixels');
  assert.equal(shrink.x,target.x);
  console.log('PASS '+width+'x'+height+' row '+(last+1)+' viewport '+target.height+' -> '+shrink.height+', shift '+(shrink.y-target.y)+'px');
  assert.equal(shrink.y,shrink.headY);
  assert.equal(shrink.rev,target.rev);
  await changeMixer();
  const closed=await state('closed-'+i);
  assert.equal(closed.y,shrink.y,'closing mixer should not snap back');
  assert.equal(closed.x,shrink.x); assert.equal(closed.headY,closed.y);
  await choose(0);
  const box=await page.locator('.arrangement-scroll').boundingBox();
  await page.mouse.move(box.x+box.width*.6,box.y+box.height*.6);await page.mouse.wheel(0,400);await wait(350);
  const scrolled=await state('before-intentional-scroll-'+i);
  assert.ok(scrolled.y>=398 && scrolled.y<=402,'manual wheel should move about 400px');
  assert.equal(scrolled.visible,false);
  await changeMixer();
  const held=await state('retain-offscreen-'+i);
  assert.equal(held.y,scrolled.y);assert.equal(held.active,scrolled.active);assert.equal(held.headY,held.y);
  await changeMixer();
  const hiddenClosed=await state('retained-after-close-'+i);
  assert.equal(hiddenClosed.y,scrolled.y);assert.equal(hiddenClosed.headY,hiddenClosed.y);
  if(i===0) {
   const below=Math.floor((hiddenClosed.y+hiddenClosed.height-26)/52)-1;
   await choose(below);
   const before=await state('scrolled-in-view');
   assert.equal(before.y,scrolled.y);assert.equal(before.visible,true);
   await changeMixer();
   const after=await state('scrolled-revealed');
   assert.equal(after.visible,true);assert.equal(after.headY,after.y);
   assert.equal(after.y,before.y+before.rowBottom-after.height);
   await changeMixer();
   assert.equal((await state('scrolled-close')).y,after.y);
   console.log('PASS already fitting row and pre-scrolled selected row: '+before.y+' -> '+after.y+'px');
  }
 }
 await validateIntegrity('unchanged');
 assert.deepEqual(errors,[]);
 console.log('PASS mixer resize: minimal visibility scroll vs voluntary 400px scroll; no musical data changed');
}finally{
 if(app) {await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy()}).catch(()=>{});await app.close().catch(()=>{});}
}
