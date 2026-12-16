import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { _electron as electron } from 'playwright'; import { createServer } from 'vite';
const server={resolvedUrls:{local:[]}, close:async()=>{}};
const profile=await mkdtemp(path.join(os.tmpdir(),'neonbs-group-fixture-'));
const filename=path.join(profile,'Fixture.nbsx'), now=new Date().toISOString(), ppq=960;
const tracks=Array.from({length:48},(_,i)=>({id:'track-'+i,name:'Track '+i,color:'#70bba0',instrumentId:'harp',volume:1,pan:0,muted:false,solo:false,locked:false}));

const regions=tracks.filter(t=>!t.kind).map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'pat',start:i*960,length:960,offset:0,loop:false}));
const sample={format:'nbsx',version:2,id:'group-fixture',name:'Group fixture',author:'',description:'',createdAt:now,modifiedAt:now,ppq,tracks,regions,assets:[], arrangementTrackGroups:[{id:'group-middle',name:'Middle group',collapsed:false,trackIds:['track-24','track-25','track-26']},{id:'group-bottom',name:'Bottom group',collapsed:true,trackIds:['track-45','track-46','track-47']}],
 tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
 instruments:[{id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
 patterns:[{id:'pat',name:'Marker',length:960,notes:[{id:'note',tick:0,midi:66,duration:120,velocity:.8,pan:0,detune:0,height:0}]}],
 audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:0,directional:false,mode:'vanilla'}};
Object.assign(regions[24],{start:1920,length:2200,offset:480,loop:true});sample.patterns[0].notes=[{...sample.patterns[0].notes[0],id:"lo",tick:240,midi:57},{...sample.patterns[0].notes[0],id:"hi",tick:720,midi:72}]; await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(sample))}));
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
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let app,page;
try {
 [app,page]=await launch();assert.equal(page.url(),'nbsx://app/index.html');
 const h=i=>page.locator('[data-testid=track-header][data-track-id="track-'+i+'"]');
 const folder=name=>page.getByTestId('track-folder-header').filter({hasText:name});
 const lane=id=>page.locator('.arrangement-lane[data-sort-track-id="folder:'+id+'"]');
 const hot=process.platform==='darwin'?'Meta':'Control';
 const capture=()=>page.evaluate(()=>{
  const t=document.querySelector('.arrangement-scroll'),h=document.querySelector('.track-header-list');
  const all=[...h.querySelectorAll('[data-sort-row-id]')],lines=[...t.querySelectorAll('[data-sort-track-id]')];
  return {top:t.scrollTop,left:t.scrollLeft,head:h.scrollTop,max:t.scrollHeight-t.clientHeight,
    groupY:document.querySelector('[data-sort-row-id="folder:group-middle"]').getBoundingClientRect().top,
    alignment:Math.max(...all.map((e,i)=>lines[i]?.dataset.sortTrackId===e.dataset.sortRowId?Math.abs(e.getBoundingClientRect().top-lines[i].getBoundingClientRect().top):999))};
 });
 const home=async target=>{
   const wanted=await target.evaluate(e=>{const t=document.querySelector('.arrangement-scroll'),h=document.querySelector('.track-header-list');const ypos=e.getBoundingClientRect().top-h.getBoundingClientRect().top+h.scrollTop;t.scrollTop=Math.max(0,ypos-8);return t.scrollTop;});
   await page.waitForFunction(y=>Math.abs(document.querySelector('.track-header-list').scrollTop-y)<=1,wanted);
 };
 async function fold(name,collapse){await folder(name).getByRole('button',{name:(collapse?'折叠分组 ':'展开分组 ')+name}).click();await delay(160);}
 function sameScroll(a,b,name){
  assert.ok(Math.abs(Math.min(a.top,b.max)-b.top)<=1,name+': '+a.top+' -> '+b.top+' (max '+b.max+')');
  assert.ok(b.alignment<=1 && Math.abs(b.top-b.head)<=1,name+' left and right desynced');
  assert.ok(Math.abs(a.left-b.left)<=1,name+' horizontal scroll moved');
 }
 await page.evaluate(()=>{
   window.foldMoves=[];const old=Element.prototype.animate;
   Element.prototype.animate=function(frames,options){
     const key=this.getAttribute('data-sort-row-id')||this.getAttribute('data-sort-track-id');
     if(key)window.foldMoves.push({key,side:this.classList.contains('track-header')?'left':'right',frames,options});
     return old.call(this,frames,options);
   };
 });
 await h(0).locator('.track-name-button').click();await home(folder('Middle group'));
 await page.locator('.arrangement-scroll').evaluate(s=>s.scrollLeft=24);
 const before=await capture();assert.ok(before.left>0);assert.ok(before.top>700);
 const canvas=lane('group-middle').getByTestId('folder-midi-summary');await canvas.waitFor();
 const source=page.locator('[data-region-id="r24"]');
 const shown=await source.boundingBox(), paper=await canvas.boundingBox(), scale=shown.width/2200;
 const origin=shown.x-paper.x;
 const inspectInk=async()=>canvas.evaluate(node=>{
   const c=node.getContext('2d'),px=c.getImageData(0,0,node.width,node.height).data, dpr=node.width/node.clientWidth, cols=[];
   for(let x=0;x<node.width;x++){
     for(let y=2;y<node.height-2;y++){const i=(y*node.width+x)*4;if(px[i]>165 && px[i+1]>185 && px[i+3]>80){cols.push(x/dpr);break;}}
   }
   return cols;
 });
 await fold('Middle group',true);const closed=await capture();sameScroll(before,closed,'middle collapse');assert.ok(Math.abs(before.groupY-closed.groupY)<=1);
 assert.equal(await h(24).count(),0);assert.equal(await h(26).count(),0);assert.equal(await h(0).locator('[aria-pressed=true].track-name-button').count(),1);
 const ink=await inspectInk();
 assert.ok(ink.length>0,'collapsed folder canvas has MIDI notes');
 for(const tick of [240,720,1200,1680,2160]){
   const x=origin+tick*scale;
   if(x>3&&x<(paper.width-3))assert.ok(ink.some(v=>Math.abs(v-x)<=3),'missing onset '+tick+' at x '+x);
 }
 assert.ok(!ink.some(x=>x>origin-1 && x<origin+5),'trimmed source onset leaked into summary');
 await fold('Middle group',false);const opened=await capture();sameScroll(closed,opened,'middle expand');assert.ok(Math.abs(closed.groupY-opened.groupY)<=1);
 assert.equal(await h(24).count(),1);assert.equal(await h(26).count(),1);assert.equal(await h(0).locator('[aria-pressed=true].track-name-button').count(),1);
 const movements=await page.evaluate(()=>window.foldMoves);
 for(const trackId of ['track-24','track-27']){
   const rows=movements.filter(r=>r.key===trackId);
   assert.ok(rows.some(a=>a.side==='left'&&rows.some(b=>b.side==='right'&&JSON.stringify(b.frames)===JSON.stringify(a.frames)&&a.options.duration===b.options.duration)),trackId+' fold not synchronized');
 }
 for(let i=0;i<6;i++) {
   await folder('Middle group').locator('button').evaluate(button=>button.click());
   assert.ok(await page.evaluate(()=>Array.from(document.querySelectorAll('[data-sort-row-id],[data-sort-track-id]'))
     .every(row=>row.getAnimations().filter(a=>a.effect?.getTiming().duration===135).length<=1)),'overlapping folder animations');
 }
 await delay(150);const reversed=await capture();sameScroll(before,reversed,'rapid toggle');assert.ok(Math.abs(before.groupY-reversed.groupY)<=1);
 await home(folder('Bottom group'));await fold('Bottom group',false);
 await page.locator('.arrangement-scroll').evaluate(s=>s.scrollTop=s.scrollHeight);
 const bottom=await capture();await fold('Bottom group',true);const shorter=await capture();sameScroll(bottom,shorter,'bottom collapse');assert.ok(shorter.top>bottom.top-160);
 await page.emulateMedia({reducedMotion:'reduce'});const animations=await page.evaluate(()=>window.foldMoves.length);
 await home(folder('Middle group'));const a=await capture();await fold('Middle group',true);const b=await capture();sameScroll(a,b,'reduced motion fold');
 assert.equal(await page.evaluate(()=>window.foldMoves.length),animations);
 const originalCount=await page.getByTestId('region').count();
 await lane('group-middle').dblclick({position:{x:42,y:18}});assert.equal(await page.getByTestId('region').count(),originalCount);
 await lane('group-middle').evaluate(node=>{const t=new DataTransfer();t.items.add(new File([new Uint8Array([1,2])],'read-only.mid',{type:'audio/midi'}));node.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:t}));});
 assert.equal(await page.getByTestId('region').count(),originalCount);
 await page.keyboard.press(hot+'+s');
 for(let i=0;i<30;i++){if((await decode()).arrangementTrackGroups[0].collapsed)break;await delay(60)}
 const manifest=await decode();assert.equal(manifest.tracks.length,48);assert.deepEqual(manifest.regions,regions);
 assert.deepEqual(errors,[]);
 console.log('PASS 48 tracks: selected first track unchanged; middle fold/expand '+before.top+' -> '+closed.top+' -> '+opened.top+'; bottom collapse '+bottom.top+' -> '+shorter.top+' (new max '+shorter.max+'); synchronized animation/reduced motion; real trimmed/looped notes within visible group summary; read-only save.');
}finally{if(app){try{await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy()});}catch{}await app.close()}await server.close();}
