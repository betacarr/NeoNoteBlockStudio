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
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
try {
 [app,page]=await launch();assert.equal(page.url(),'nbsx://app/index.html');
 await page.evaluate(()=>{
   window.treeMoves=[];const old=Element.prototype.animate;
   Element.prototype.animate=function(frames,options){
     const key=this.getAttribute('data-sort-row-id')||this.getAttribute('data-sort-track-id');
     if(key)window.treeMoves.push({key,side:this.classList.contains('track-header')?'left':'right',frames});
     return old.call(this,frames,options);
   }
 });
 const id=i=>'track-'+i, h=i=>page.locator('[data-testid=track-header][data-track-id="'+id(i)+'"]');
 const fHead=()=>page.getByTestId('track-folder-header'),fLane=()=>page.getByTestId('track-folder-lane');
 const hot=process.platform==='darwin'?'Meta':'Control';
 const shapes=async(keys)=>{
    await page.waitForFunction(keys=>JSON.stringify([...document.querySelectorAll('.track-header[data-sort-row-id]')].map(n=>n.dataset.sortRowId.startsWith('folder:')?'folder':n.dataset.sortRowId))===JSON.stringify(keys),keys);
    const rows=await page.evaluate(()=>[...document.querySelectorAll('.track-header[data-sort-row-id]')].map((l,i)=>{
      const r=document.querySelectorAll('.arrangement-lane')[i];return {same:l.dataset.sortRowId===r?.dataset.sortTrackId,delta:r?Math.abs(l.getBoundingClientRect().top-r.getBoundingClientRect().top):999};
    }));assert.ok(rows.every(r=>r.same&&r.delta<=1),JSON.stringify(rows));
 };
 const expected=(...v)=>v.map(x=>typeof x==='number'?id(x):x);
 const matches=(...v)=>shapes(expected(...v));
 const click=(i,modifiers)=>h(i).click({position:{x:40,y:20},modifiers});
 await matches(0,1,2,3,4,5);
 assert.equal(await page.locator('.track-caption-actions > :is(button,details)').count(),1);
 await click(0);await click(2,[hot]);await h(2).click({button:'right'});await page.getByRole('menuitem',{name:/将 2 条轨道建组/}).click();
 await matches('folder',0,2,1,3,4,5);
 assert.equal(await page.locator('.arrangement-child-header').count(),2);
 assert.equal(await fHead().locator('svg').count(),1);
 await page.mouse.move(8,8);
 const styleOf=loc=>loc.evaluate(async el=>{
  // Track rows fade their background over 80 ms when motion is enabled.
  // Compare the settled hover/selection states, not two unrelated animation frames.
  await Promise.allSettled(el.getAnimations()
    .filter(x=>x.transitionProperty==='background-color').map(x=>x.finished));
  const s=getComputedStyle(el), r=el.getBoundingClientRect();
  return {bg:s.backgroundColor,shadow:s.boxShadow,radius:s.borderRadius,width:r.width,height:r.height};
});
 const dropFocus=()=>page.evaluate(()=>document.getElementById('folder-test-focus-neutral')?.focus());
 await page.evaluate(()=>{const b=document.createElement('button');b.id='folder-test-focus-neutral';b.style.cssText='position:fixed;left:0;top:0;opacity:0;pointer-events:none';document.body.append(b);b.focus();});
 const neutral=await styleOf(fHead()), ordinary=await styleOf(h(3));
 assert.deepEqual(neutral,ordinary,'Neutral folder shares ordinary row appearance and bounds');
 const laneStyle=await styleOf(fLane());
 const plainLaneStyle=await styleOf(page.locator('.arrangement-lane[data-track-id="track-3"]'));
 assert.equal(laneStyle.bg,plainLaneStyle.bg,'Folder lane has no special colored background');
 assert.equal(await page.locator('.arrangement-folder-end').count(),1);
 assert.equal(await page.locator('.arrangement-folder-end').getAttribute('data-track-id'),'track-2');
 assert.deepEqual(await fLane().evaluate(el=>{const s=getComputedStyle(el,'::before');return [s.height,s.pointerEvents];}),['2px','none']);
 assert.deepEqual(await page.locator('.arrangement-folder-end').evaluate(el=>{const s=getComputedStyle(el,'::after');return [s.height,s.pointerEvents];}),['2px','none']);

 await click(3);await page.mouse.move(8,8);
 const active=await styleOf(h(3)); assert.notEqual(active.shadow,'none');
 await fHead().locator('.track-group-label').focus();
 const focused=await styleOf(fHead());assert.deepEqual(focused,active,'Focused folder ring matches the full active track row');
 assert.equal(await fHead().locator('.track-group-label').evaluate(el=>getComputedStyle(el).outlineStyle),'none','No second smaller focus outline');
 await dropFocus();
 console.log('PASS Folder neutral background and full row focus styling match ordinary tracks.');

 assert.equal(await fLane().locator('.region,.audio-region').count(),0);
 const count=await page.locator('.arrangement-lane .region').count();
 await fLane().dblclick({position:{x:40,y:20}});
 assert.equal(await page.locator('.arrangement-lane .region').count(),count);
 await fLane().evaluate(node=>{const t=new DataTransfer();t.items.add(new File([new Uint8Array([1,2])],'folder-must-not-import.mid',{type:'audio/midi'}));node.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:t}));});
 await matches('folder',0,2,1,3,4,5);
 await fHead().getByRole('button',{name:/折叠分组/}).click();await matches('folder',1,3,4,5);
 assert.equal(await page.locator('.arrangement-folder-end').count(),0,'Collapsed group has no visible child end marker');
 assert.equal(await h(0).count(),0);assert.equal(await h(2).count(),0);
 await fHead().getByRole('button',{name:/展开分组/}).click();await matches('folder',0,2,1,3,4,5);
 await fHead().click({button:'right'});await page.getByRole('textbox',{name:'分组名称'}).fill('合奏树');
 await page.getByRole('textbox',{name:'分组名称'}).press('Enter');
 await fHead().getByRole('button',{name:'折叠分组 合奏树'}).waitFor();
 const drag=async(source,target,y,check)=>{const s=await source.boundingBox(),t=await target.boundingBox();
   await page.mouse.move(s.x+Math.min(72,s.width*.45),s.y+s.height*.45);await page.mouse.down();await page.mouse.move(t.x+45,t.y+y,{steps:12});
   if(check)await check();await page.mouse.up();
 };
 const lines=()=>page.locator('.track-header.track-drop-before,.track-header.track-drop-after,.arrangement-lane.track-drop-before,.arrangement-lane.track-drop-after').count();
 await drag(h(2),fHead(),4,async()=>assert.equal(await lines(),0));await matches('folder',0,2,1,3,4,5);
 await drag(h(2),h(0),4,async()=>assert.equal(await lines(),2));await pause(200);await matches('folder',2,0,1,3,4,5);
 await drag(fHead(),h(3),45,async()=>assert.equal(await lines(),2));await pause(200);await matches(1,3,'folder',2,0,4,5);
 const animations=await page.evaluate(()=>window.treeMoves.filter(x=>x.key.startsWith('folder:')));
 assert.ok(animations.some(x=>x.side==='left')&&animations.some(x=>x.side==='right'));
 // The pointer starts on the inert folder lane and crosses real tracks. The existing marquee renders and releases.
 const box=await fLane().boundingBox(), real=await page.locator('.arrangement-lane[data-track-id="track-0"]').boundingBox();
 await page.mouse.move(box.x+18,box.y+15);await page.mouse.down();
 await page.mouse.move(box.x+108,real.y+29,{steps:10});await page.getByTestId('region-marquee').waitFor();await page.mouse.up();
 await page.getByTestId('region-marquee').waitFor({state:'hidden'});
 await fHead().getByRole('button',{name:'折叠分组 合奏树'}).click();
 await page.keyboard.press(hot+'+s');for(let i=0;i<45;i++){if((await decode()).arrangementTrackGroups?.[0]?.collapsed)break;await pause(100)}
 const manifest=await decode();assert.equal(manifest.tracks.length,6);assert.deepEqual(manifest.regions,regions);assert.equal(manifest.arrangementTrackGroups[0].name,'合奏树');assert.equal(manifest.arrangementTrackGroups[0].collapsed,true);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy()));await app.close();[app,page]=await launch();await matches(1,3,'folder',4,5);
 await fHead().getByRole('button',{name:'展开分组 合奏树'}).focus();await page.keyboard.press(hot+'+Shift+g');await matches(1,3,2,0,4,5);
 assert.deepEqual(errors,[]);
 console.log('PASS Electron independent folder rows/lanes, collapse hides every child, indentation and folder controls, MIDI drop/double-click blocked, marquee crosses safe, synchronized drag/FLIP, NBSX no synthetic track, reopen and keyboard ungroup.');
}catch(err){console.error(err);process.exitCode=1;}finally{if(app){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{});}await server.close();}
