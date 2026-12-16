import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { _electron as electron } from 'playwright'; import { createServer } from 'vite';
const server={resolvedUrls:{local:[]}, close:async()=>{}};
const profile=await mkdtemp(path.join(os.tmpdir(),'neonbs-group-fixture-'));
const filename=path.join(profile,'Fixture.nbsx'), now=new Date().toISOString(), ppq=960;
const tracks=Array.from({length:6},(_,i)=>({id:'track-'+i,name:'Track '+i,color:'#70bba0',instrumentId:'harp',volume:1,pan:0,muted:false,solo:false,locked:false}));
tracks[4].kind='audio';tracks[4].audioGroup={sourceClipId:'stem',collapsed:false};tracks[5].kind='audio';tracks[5].parentTrackId=tracks[4].id;
const regions=tracks.filter(t=>!t.kind).map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'pat',start:i*960,length:960,offset:0,loop:false}));
const sample={format:'nbsx',version:2,id:'group-fixture',name:'Group fixture',author:'',description:'',createdAt:now,modifiedAt:now,ppq,tracks,regions,assets:[],
 tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
 instruments:[{id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
 patterns:[{id:'pat',name:'Marker',length:960,notes:[{id:'note',tick:0,midi:66,duration:120,velocity:.8,pan:0,detune:0,height:0}]}],
 audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:0,directional:false,mode:'vanilla'}};
await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(sample))}));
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
let app,page;
try {
 [app,page]=await launch();
 assert.equal(page.url(),'nbsx://app/index.html');
 await page.evaluate(()=>{
   window.trackAnimations=[];
   const old=Element.prototype.animate;
   Element.prototype.animate=function(keyframes,options) {
     const id=this.getAttribute('data-track-id')||this.getAttribute('data-sort-track-id');
     if(id)window.trackAnimations.push({id,kind:this.classList.contains('track-header')?'head':'lane',keyframes,options});
     return old.call(this,keyframes,options);
   };
 });
 const id=i=>'track-'+i, order=(...i)=>i.map(id), h=i=>page.locator('[data-testid=track-header][data-track-id="'+id(i)+'"]');
 const hot=process.platform==='darwin'?'Meta':'Control';
 const selected=()=>page.locator('.track-header.selection-track').evaluateAll(rows=>rows.map(x=>x.dataset.trackId));
 const click=async(i,modifiers)=>h(i).click({position:{x:40,y:20},modifiers});
 await expectVisible(page,order(0,1,2,3,4,5));
 assert.equal(await page.locator('.track-header input[type=checkbox], .track-header [draggable=true], [data-testid=create-arrangement-group], .track-headers > .add-track').count(),0);
 assert.equal(await page.locator('.track-caption-actions > :is(button,details)').count(),1);
 await page.getByLabel('添加轨道').click();
 await page.getByRole('button',{name:/显示和弦轨|隐藏和弦轨/,exact:true}).click();
 await page.getByLabel('添加轨道').click();
 await page.getByRole('button',{name:/显示和弦轨|隐藏和弦轨/,exact:true}).click();
 await click(0); assert.deepEqual(await selected(),order(0));
 await click(2,[hot]);assert.deepEqual(await selected(),order(0,2));
 await click(2,[hot]);assert.deepEqual(await selected(),order(0));
 await click(3,['Shift']);assert.deepEqual(await selected(),order(2,3));
 await click(0);await click(2,[hot]); 
 await h(2).click({button:'right'});
 const useMenu=page.getByRole('menuitem',{name:/将 2 条轨道建组/});
 assert.match(await useMenu.innerText(),/G/);await useMenu.click();
 await expectVisible(page,order(0,2,1,3,4,5));
 await h(0).focus();await page.keyboard.press(hot+'+Shift+g');await expectVisible(page,order(0,1,2,3,4,5));
 await click(0);await click(2,[hot]);await page.keyboard.press(hot+'+g');await expectVisible(page,order(0,2,1,3,4,5));
 const drag=async(source,target,y,observation)=>{
   const s=await source.boundingBox(), t=await target.boundingBox();
   await page.mouse.move(s.x+s.width*.38,s.y+s.height*.48);await page.mouse.down();
   await page.mouse.move(t.x+t.width*.38,t.y+y,{steps:10});
   if(observation)await observation();
   await page.mouse.up();
 };
 const lines=()=>page.locator('.track-header.track-drop-before,.track-header.track-drop-after,.arrangement-lane.track-drop-before,.arrangement-lane.track-drop-after').count();
 const observeLine=async()=>{assert.equal(await lines(),2)};
 await drag(h(2),h(0),4,async()=>{await observeLine();await expectVisible(page,order(0,2,1,3,4,5));await page.keyboard.press('Escape');assert.equal(await lines(),0)});
 await expectVisible(page,order(0,2,1,3,4,5));
 await drag(h(2),h(3),46,async()=>assert.equal(await lines(),0));
 await expectVisible(page,order(0,2,1,3,4,5));
 await drag(h(2),h(0),4,observeLine);
 await page.waitForFunction(()=>window.trackAnimations?.length>=4);
 const animation=await page.evaluate(()=>window.trackAnimations);
 for(const i of [0,2]){
   const a=animation.find(x=>x.id==='track-'+i&&x.kind==='head'),b=animation.find(x=>x.id==='track-'+i&&x.kind==='lane');assert.ok(a&&b);assert.deepEqual(a.keyframes,b.keyframes);
 }
 await page.waitForTimeout(210);await expectVisible(page,order(2,0,1,3,4,5));
 await page.keyboard.press(hot+'+z');await expectVisible(page,order(0,2,1,3,4,5));
 const group=h(0).locator('.track-group-label');
 await drag(group,h(3),45,observeLine);
 await page.waitForTimeout(210);await expectVisible(page,order(1,3,0,2,4,5));
 await page.emulateMedia({reducedMotion:'reduce'});const before=await page.evaluate(()=>window.trackAnimations.length);
 await drag(h(3),h(1),4,observeLine);await expectVisible(page,order(3,1,0,2,4,5));
 assert.equal(await page.evaluate(()=>window.trackAnimations.length),before);
 await h(0).locator('.track-group-label').click();await expectVisible(page,order(3,1,0,4,5));
 await h(0).locator('.track-group-label').click();await expectVisible(page,order(3,1,0,2,4,5));
 // Audio dialog cancellation must not create a track.
 await app.evaluate(({dialog})=>{ globalThis.audioPickerCalls=0; dialog.showOpenDialog=async()=>{globalThis.audioPickerCalls++;return {canceled:true,filePaths:[]};}; });
 await page.getByLabel('添加轨道').click(); await page.getByRole('button',{name:'导入音频',exact:true}).click();
 for(let i=0;i<20 && !(await app.evaluate(()=>globalThis.audioPickerCalls));i++)await page.waitForTimeout(50);
 assert.equal(await app.evaluate(()=>globalThis.audioPickerCalls),1); await expectVisible(page,order(3,1,0,2,4,5));
 // The default item is the ordinary note track and activates by keyboard.
 await page.getByLabel('添加轨道').focus();await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.activeElement?.textContent==='普通音符轨');
 await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.querySelectorAll('[data-testid=track-header]').length===7);
 // Drum creation opens its own editor. Closing it then double-clicking its row must reopen.
 await page.getByLabel('添加轨道').click();
 await page.getByRole('button',{name:'添加鼓组轨',exact:true}).click();
 const drumDialog=page.getByRole('dialog').first();await drumDialog.waitFor();
 await page.keyboard.press('Escape');await drumDialog.waitFor({state:'hidden'});
 const actual=page.locator('[data-testid=track-header]').last();
 await actual.locator('.track-name-button').dblclick();
 await drumDialog.waitFor();
 assert.deepEqual(errors,[]);
 console.log('PASS Windows/Mac-ready Electron track-layer smoke: selection, shortcuts, context group, two-side drop marks, no mid-drag reorder, invalid/cancel, native pointer drop and synchronized FLIP, reduced motion, collapsed group, chord menu and drum double-click');
} catch (error) { console.error('SMOKE',error); process.exitCode=1; } finally { await app?.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{}); await app?.close().catch(()=>{}); await server.close(); }
