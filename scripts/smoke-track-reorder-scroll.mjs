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
const sample={format:'nbsx',version:2,id:'group-fixture',name:'Group fixture',author:'',description:'',createdAt:now,modifiedAt:now,ppq,tracks,regions,assets:[], arrangementTrackGroups:[{id:'group-middle',name:'Middle group',collapsed:false,trackIds:['track-24','track-25','track-26']},{id:'group-bottom',name:'Bottom group',collapsed:true,trackIds:['track-43','track-44','track-45']}],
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
const base=process.argv.includes('--baseline'),delay=ms=>new Promise(r=>setTimeout(r,ms));
let app,page;
try {
 [app,page]=await launch();assert.equal(page.url(),'nbsx://app/index.html');
 const h=i=>page.locator('[data-testid=track-header][data-track-id="track-'+i+'"]');
 const folder=name=>page.getByTestId('track-folder-header').filter({hasText:name});
 const hot=process.platform==='darwin'?'Meta':'Control';
 const capture=()=>page.evaluate(()=>{
  const t=document.querySelector('.arrangement-scroll'),h=document.querySelector('.track-header-list'), clip=h.getBoundingClientRect();
  const all=[...h.querySelectorAll('[data-sort-row-id]')],lines=[...t.querySelectorAll('[data-sort-track-id]')];
  const first=all.find(e=>e.getBoundingClientRect().bottom>clip.top+2)?.dataset.sortRowId;
  return {top:t.scrollTop,head:h.scrollTop,max:t.scrollHeight-t.clientHeight,first,
    order:all.map(e=>e.dataset.sortRowId),alignment:Math.max(...all.map((e,i)=>lines[i]?.dataset.sortTrackId===e.dataset.sortRowId?Math.abs(e.getBoundingClientRect().top-lines[i].getBoundingClientRect().top):999))};
 });
 const home=async target=>{
   const wanted=await target.evaluate(e=>{const t=document.querySelector('.arrangement-scroll'),h=document.querySelector('.track-header-list');const ypos=e.getBoundingClientRect().top-h.getBoundingClientRect().top+h.scrollTop;t.scrollTop=Math.max(0,ypos-8);return t.scrollTop;});
   await page.waitForFunction(y=>Math.abs(document.querySelector('.track-header-list').scrollTop-y)<=1,wanted);
 };
 const toBottom=async()=>{await page.locator('.arrangement-scroll').evaluate(e=>e.scrollTop=e.scrollHeight);await page.waitForFunction(()=>Math.abs(document.querySelector('.track-header-list').scrollTop-document.querySelector('.arrangement-scroll').scrollTop)<=1);};
 const drag=async(from,to,y=4,operation)=>{
   const s=await from.boundingBox(),t=await to.boundingBox();assert.ok(s&&t,'drag rows have boxes');
   await page.mouse.move(s.x+Math.min(65,s.width*.45),s.y+22);await page.mouse.down();
   await page.mouse.move(t.x+65,t.y+y,{steps:10});
   const move=await page.locator('.track-header.track-drop-before,.track-header.track-drop-after,.arrangement-lane.track-drop-before,.arrangement-lane.track-drop-after').count();assert.equal(move,2,'paired drop marks');
   if(operation)await operation();
   await page.mouse.up(); await delay(210);
 };
 const placed=(state,from,to,after=false)=>assert.equal(state.order.indexOf(from),state.order.indexOf(to)+(after?1:-1));
 const stable=(name,b,a)=>{
   assert.ok(b.top>360,name+' fixture not scrolled: '+b.top);
   assert.ok(Math.abs(b.top-a.top)<=1,name+' moved viewport '+b.top+' → '+a.top);
   assert.ok(Math.abs(a.top-a.head)<=1&&a.alignment<=1,name+' misaligned '+JSON.stringify(a));
   console.log(name+' '+b.top+' → '+a.top+' | top row '+b.first+' → '+a.first+' | align '+a.alignment+'px');
 };
 await h(0).locator('.track-name-button').click();await home(h(21));const mid=await capture();
 await drag(h(23),h(22));const midDone=await capture();placed(midDone,'track-23','track-22');
 if(base){
  assert.ok(mid.top>360&&midDone.top<120,'Expected old implementation to visibly jump to previous active track: '+JSON.stringify([mid.top,midDone.top]));
  console.log('REPRODUCED production baseline: '+mid.top+' → '+midDone.top+', active Track 0 stayed unchanged.'); 
 } else {
  stable('normal track middle drop',mid,midDone);
  await home(folder('Middle group'));const m2=await capture();await drag(h(26),h(24));const m22=await capture();placed(m22,'track-26','track-24');stable('child track middle drop',m2,m22);
  await toBottom();const low=await capture();await drag(folder('Bottom group'),h(46),45);const low2=await capture();
  placed(low2,'folder:group-bottom','track-46',true);stable('whole folder near bottom drop',low,low2);
  await toBottom();const low3=await capture();await drag(h(47),folder('Bottom group'),4,async()=>{await page.keyboard.press('Escape');});const low4=await capture();
  assert.deepEqual(low4.order,low3.order);stable('cancel near bottom',low3,low4);
  await home(h(21));let wheel;
  await drag(h(23),h(21),4,async()=>{
   const start=(await capture()).top;await page.mouse.wheel(0,42);await page.waitForFunction(old=>document.querySelector('.arrangement-scroll').scrollTop>old,start);
   wheel=await capture();await page.keyboard.press('Escape');
  });
  const afterWheel=await capture();stable('wheel at drag edge, then cancel',wheel,afterWheel);
  await h(23).locator('.track-name-button').evaluate(b=>b.click());
  await h(0).locator('.track-name-button').evaluate(b=>b.click());
  await page.waitForFunction(()=>document.querySelector('.arrangement-scroll').scrollTop<100);
  assert.deepEqual(await page.locator('.arrangement-child-header').first().evaluate(e=>[getComputedStyle(e).paddingLeft,getComputedStyle(e,'::before').content,getComputedStyle(e,'::after').content]),['24px','none','none']);
  console.log('PASS genuine selection still navigates; stable 48-track production reorder from middle and bottom.');
 }
 assert.deepEqual(errors,[]);
}finally{if(app){try{await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy()});}catch{}await app.close()}await server.close();}
