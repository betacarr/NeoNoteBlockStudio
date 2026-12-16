import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { _electron as electron } from 'playwright'; import { createServer } from 'vite';
const server={resolvedUrls:{local:[]}, close:async()=>{}};
const profile=await mkdtemp(path.join(os.tmpdir(),'neonbs-group-fixture-'));
const filename=path.join(profile,'Fixture.nbsx'), now=new Date().toISOString(), ppq=960;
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
const baseline=process.argv.includes('--baseline'),mod=process.platform==='darwin'?'Meta':'Control';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const snapshot=async()=>new Map((await decode()).regions.map(r=>[r.id,[r.start,r.trackId]]));
let app,page;
async function close(){
 if(!app)return;
 try{await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy()});}catch{}
 await app.close();app=undefined;
}
try{
 for(const state of ['ungrouped','expanded','folded']){
  sample.arrangementTrackGroups=state==='ungrouped'?[]:[{id:'protected-folder',name:'Group three',collapsed:state==='folded',trackIds:['track-0','track-1','track-2']}];
  await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(sample))}));
  [app,page]=await launch();assert.equal(page.url(),'nbsx://app/index.html');
  const r=i=>page.locator('[data-region-id="r'+i+'"]');
  const select=async(i,modifiers)=>r(i).click({position:{x:12,y:18},modifiers});
  const before=await snapshot();
  await select(14);await select(15,['Shift']);
  assert.equal(await page.locator('.region.selected').count(),2);
  const t=page.locator('.arrangement-scroll');await t.evaluate(s=>s.scrollLeft=370);
  const b=await r(14).boundingBox(), bound=await t.boundingBox();
  const x=b.x+12,y=b.y+20,dx=b.width*3;
  assert.ok(x>bound.x&&x+dx<bound.x+bound.width,'fixture drag fits visible time');
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y,{steps:13});await page.mouse.up();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('menu','save'));
  const expected=baseline&&state!=='ungrouped'?0:2880;
  for(let i=0;i<35;i++){if((await snapshot()).get('r14')[0]===before.get('r14')[0]+expected)break;await sleep(50)}
  const after=await snapshot();
  for(const id of ['r14','r15'])assert.deepEqual(after.get(id),[before.get(id)[0]+expected,before.get(id)[1]]);
  assert.deepEqual(after.get('r0'),before.get('r0'));assert.equal(after.size,22);
  console.log(state+' group: native grouped MIDI drag moved both actual regions '+expected+' ticks; same real track IDs');
  if(!baseline&&state==='folded'){
   await t.evaluate(s=>{s.scrollLeft=0;s.scrollTop=0});await select(3);await select(4,['Shift']);
   const original=await r(3).boundingBox(), folder=await page.getByTestId('track-folder-lane').boundingBox();
   await page.mouse.move(original.x+14,original.y+18);await page.mouse.down();await page.mouse.move(original.x+14,folder.y+22,{steps:8});
   await page.locator('[data-region-id="r3"][data-drop-blocked]').waitFor();
   await page.mouse.up();
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('menu','save'));
   await sleep(200);assert.deepEqual((await snapshot()).get('r3'),before.get('r3'));assert.deepEqual((await snapshot()).get('r4'),before.get('r4'));
   console.log('folder geometry target blocks multiregion drop; r3/r4 unchanged');
  }
  assert.deepEqual(errors,[]);await close();
 }
}finally{await close();await server.close();}
