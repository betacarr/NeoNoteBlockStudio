import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { _electron as electron } from 'playwright'; import { createServer } from 'vite';
const server={resolvedUrls:{local:[]}, close:async()=>{}};
let profile=await mkdtemp(path.join(os.tmpdir(),'neonbs-group-fixture-'));
let filename=path.join(profile,'Fixture.nbsx'), now=new Date().toISOString(), ppq=960;
const tracks=Array.from({length:22},(_,i)=>({id:'track-'+i,name:'Track '+i,color:'#70bba0',instrumentId:'harp',volume:1,pan:0,muted:false,solo:false,locked:false}));

const regions=tracks.filter(t=>!t.kind).map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'pat',start:i*960,length:960,offset:0,loop:false}));
const sample={format:'nbsx',version:2,id:'group-fixture',name:'Group fixture',author:'',description:'',createdAt:now,modifiedAt:now,ppq,tracks,regions,assets:[], arrangementTrackGroups:[{id:'protected-folder',name:'Hidden three',collapsed:false,trackIds:['track-0','track-1','track-2']}],
 tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
 instruments:[{id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
 patterns:[{id:'pat',name:'Marker',length:960,notes:[{id:'note',tick:0,midi:66,duration:120,velocity:.8,pan:0,detune:0,height:0}]}],
 audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:0,directional:false,mode:'vanilla'}};
sample.tracks[21].instrumentId="bell"; sample.instruments.push({...sample.instruments[0],id:"bell",name:"Bell",nbsIndex:7}); await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(sample))}));
const env={...process.env,NBSX_TEST_USER_DATA:profile,NBSX_DEV_URL:server.resolvedUrls.local[0]};delete env.ELECTRON_RUN_AS_NODE; delete env.NBSX_DEV_URL; delete env.NBSX_DEV_URL;
const errors=[];
const launch=async()=>{const app=await electron.launch({args:['.','--mute-audio','--user-data-dir='+profile,filename],env});
 const page=await app.firstWindow(); await page.locator("body").waitFor(); assert.ok(page.url()==="nbsx://app/index.html", page.url());page.on('pageerror',e=>errors.push(e.message));page.on('crash',()=>errors.push('crash'));
 page.setDefaultTimeout(8000);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1280,950));
 await page.locator('[data-testid=track-header]').first().waitFor();return [app,page]};
const visible=page=>page.locator('[data-testid=track-header]').evaluateAll(nodes=>nodes.map(n=>n.dataset.trackId));
const expectVisible=async(page,list)=>{console.log('check',list.join(','));
 await page.waitForFunction(ids=>JSON.stringify([...document.querySelectorAll('[data-testid=track-header]')].map(n=>n.dataset.trackId))===JSON.stringify(ids),list);
 assert.deepEqual(await visible(page),list);
 const dims=await page.evaluate(()=>{const hs=[...document.querySelectorAll('[data-testid=track-header]')],ls=[...document.querySelectorAll('.arrangement-lane')];return [ls.length,Math.max(0,...hs.map((h,i)=>ls[i]?Math.abs(h.getBoundingClientRect().top-ls[i].getBoundingClientRect().top):999))]});
 assert.equal(dims[0],list.length);assert.ok(dims[1]<=1,'list and timeline misalignment '+dims);
};
const decode=async()=>JSON.parse(strFromU8(unzipSync(await readFile(filename))['project.json']));
const baseline=process.argv.includes('--baseline'),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let app,page;
async function close(){
 if(!app)return;
 try{await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy()});}catch{}
 await app.close();app=undefined;
}
async function measure(){
 return page.evaluate(()=>{
  const box=document.querySelector('.studio-topbar .transport .lcd');
  const tempo=box.querySelector('input'),meter=box.querySelector('.signature-button'),strong=meter.querySelector('strong');
  const r=box.getBoundingClientRect(), centered=e=>{const x=e.getBoundingClientRect();return (x.top+x.bottom-r.top-r.bottom)/2};
  const top=document.querySelector('.studio-topbar').getBoundingClientRect();
  return {dpr:devicePixelRatio,lcd:{y:r.y,h:r.height,w:r.width},bar:{y:top.y,h:top.height,w:top.width},tempo:centered(tempo),tempoCell:centered(tempo.parentElement),meter:centered(meter),meterText:centered(strong)};
 });
}
function assertAlignment(m){
 for(const key of ['tempo','tempoCell','meter','meterText']){
   if(baseline)assert.ok(m[key]<=-3&&m[key]>=-4,'baseline expected upward shift for '+key+': '+m[key]);
   else assert.ok(Math.abs(m[key])<=.5,'not centered '+key+': '+m[key]);
 }
 assert.equal(m.lcd.h,29);
}
try{
 for(const [bpm,n,d] of [[120,4,4],[179.25,7,8]]){
  profile=await mkdtemp(path.join(os.tmpdir(),'neonbs-lcd-fixture-'));filename=path.join(profile,'Fixture.nbsx');env.NBSX_TEST_USER_DATA=profile;
  sample.tempos[0].bpm=bpm;sample.timeSignatures[0].numerator=n;sample.timeSignatures[0].denominator=d;
  await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(sample))}));
  [app,page]=await launch();assert.equal(page.url(),'nbsx://app/index.html');
  const lcd=page.locator('.studio-topbar .transport .lcd'),tempo=lcd.locator('input[type=number]'),meter=lcd.locator('.signature-button');
  assert.equal(await meter.innerText(),n+'/'+d);assert.equal(await tempo.inputValue(),String(bpm));
  for(const zoom of [1,1.25]){
   await app.evaluate(({BrowserWindow},factor)=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),zoom);
   await pause(100);
   const initial=await measure();assertAlignment(initial);
   console.log('BPM '+bpm+' · '+n+'/'+d+' · zoom '+zoom+' · '+JSON.stringify(initial));
   if(process.env.NEONBS_TOPBAR_CAPTURE&&zoom===1&&n===7)await lcd.screenshot({path:process.env.NEONBS_TOPBAR_CAPTURE});
   if(!baseline){
    const current=await tempo.inputValue();
    await tempo.focus();await tempo.fill(zoom===1?'133.75':'141.5');assert.ok(await tempo.evaluate(x=>x===document.activeElement));
    const typing=await measure();assertAlignment(typing);assert.deepEqual(typing.lcd,initial.lcd);assert.deepEqual(typing.bar,initial.bar);
    await tempo.press('Escape');assert.equal(await tempo.inputValue(),current);
    await tempo.focus();await tempo.fill(zoom===1?'133.75':'141.5');await tempo.press('Enter');
    assert.equal(await tempo.inputValue(),zoom===1?'133.75':'141.5');assert.equal(await tempo.evaluate(x=>x===document.activeElement),false);
    const committed=await measure();assertAlignment(committed);assert.deepEqual(committed.lcd,initial.lcd);assert.deepEqual(committed.bar,initial.bar);
    await meter.click();const dialog=page.getByRole('dialog').first();await dialog.waitFor();await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
    assert.deepEqual((await measure()).lcd,initial.lcd);assert.deepEqual((await measure()).bar,initial.bar);
   }
  }
  assert.deepEqual(errors,[]);await close();
 }
 console.log((baseline?'REPRODUCED':'PASS')+' transport BPM and meter physical cell alignment at renderer zoom 100/125%; normal, focus/edit and timing dialog.');
}finally{await close();await server.close();}
