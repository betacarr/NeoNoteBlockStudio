// Run against a production build: node scripts/bench-all-roll.mjs 5000 (or 20000 / 48000).
// Each invocation creates an isolated Electron profile and a generated NBSX fixture.
// openMs = real keydown to a populated piano-only viewport plus two animation frames.
// Wheel times = consecutive RAF intervals, not GPU counters. boxMs includes six real
// pointer moves. Use NEO_PROFILE=1 for the V8 profile and NEO_PLAY=1 for a seek/play probe.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { _electron as electron } from 'playwright';

const profile=await mkdtemp(path.join(os.tmpdir(),'neonbs-multi-'));
const filename=path.join(profile,'Multi roll.nbsx');
const ppq=960, now=new Date().toISOString();
const count=Number(process.argv[2]??5000), channels=count<=5000?20:count<=20000?32:48;
const tracks=Array.from({length:channels},(_,i)=>({
  id:'t'+i,name:'Voice '+i,color:['#ff6338','#17cbcd','#799f47','#dc5671','#298ddd'][i%5],instrumentId:'harp',
  volume:1,pan:0,muted:false,solo:false,locked:false
}));
const length=Math.ceil(count/channels)*480+4000;
const project={
  format:'nbsx',version:2,id:'multi-test',name:'Roll test',author:'',description:'',
  createdAt:now,modifiedAt:now,ppq,tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
  tracks,assets:[],instruments:[{id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',
    nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
  patterns:tracks.map((t,i)=>({id:'p'+i,name:t.name,length, notes:
    Array.from({length:Math.floor((count+channels-1-i)/channels)},(_,j)=>({
      id:'n-'+i+'-'+j,tick:j*480+(i%4)*120,duration:360,midi:40+(i*7+j*11)%48,velocity:0.5+((i+7*j)%12)/24,pan:0,detune:0,height:0
    }))
  })),
  regions:tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'p'+i,start:(i%3)*480,length,offset:0,loop:false})),
  audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:0,directional:false,mode:'vanilla'}
};
const env={...process.env,NBSX_TEST_USER_DATA:profile};
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
const mod=process.platform==='darwin'?'Meta':'Control';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let app, page;
const errors=[];
try {
  await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(project))}));
  app=await electron.launch({args:['.','--mute-audio','--user-data-dir='+profile,filename],env});
  assert.equal(path.resolve(await app.evaluate(({app})=>app.getPath('userData'))),path.resolve(profile));
  page=await app.firstWindow();
  assert.equal(page.url(),'nbsx://app/index.html');
  page.setDefaultTimeout(20000);
  page.on('pageerror',err=>errors.push(err.message));
  await app.evaluate(({BrowserWindow,dialog},name)=>{
    const window=BrowserWindow.getAllWindows()[0];
    window.unmaximize();
    window.setContentSize(1440,920);
    dialog.showSaveDialog=async()=>({canceled:false,filePath:name});
  },filename);
  const clip=i=>page.locator('[data-testid="region"][data-region-id="r'+i+'"]');
  const canvas=page.locator('.piano-viewport > canvas[data-roll-regions]');
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  await clip(0).waitFor();
  await clip(0).click({position:{x:32,y:12}});
  await pause(200);
  await settle();
  const session = process.env.NEO_PROFILE ? await page.context().newCDPSession(page) : null;
  if(session) { await session.send('Profiler.enable'); await session.send('Profiler.start'); }
  await page.evaluate(()=>{
    window.perf={draw:0,start:0};
    const proto=CanvasRenderingContext2D.prototype;
    const image=proto.drawImage;
    window.perf.cached=0;
    proto.drawImage=function(...args){
      if(this.canvas.hasAttribute('data-roll-regions')) window.perf.cached++;
      return image.apply(this,args);
    };
    const clear=proto.clearRect;
    proto.clearRect=function(...args){
      if(this.canvas.hasAttribute('data-roll-regions')) window.perf.draw++;
      return clear.apply(this,args);
    };
    window.addEventListener('keydown',e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='a') window.perf.start=performance.now();
      if(e.key==='ArrowUp')window.perf.edit=performance.now();
    },true);
    window.addEventListener('pointerdown',()=>window.perf.box=performance.now(),true);
  });
  await page.keyboard.press(mod+'+a');
  await page.keyboard.press(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"] .piano-viewport > canvas[data-roll-notes="'+count+'"]').waitFor();
  await settle();
  const report=await canvas.evaluate(c=>({
    count:Number(c.dataset.rollNotes),channels:Number(c.dataset.rollRegions),zoom:Number(c.dataset.zoom),
    openMs:Math.round(performance.now()-window.perf.start),openPaints:window.perf.draw
  }));
  assert.equal(report.count,count);
  assert.equal(report.channels,channels);
  console.log('open',JSON.stringify(report));
  const frame=async(stage,n)=>canvas.evaluate(async(c,[stage,n])=>{
    const r=c.getBoundingClientRect(),frames=[];
    const next=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(performance.now())));
    let prev=await next();window.perf.draw=0;
    const before=[c.dataset.zoom,c.dataset.scrollX,c.dataset.scrollY];
    for(let i=0;i<n;i++){
      const zoom=stage==='zoom';
      c.dispatchEvent(new WheelEvent('wheel',{deltaX:zoom?0:(i%8<4?17:-17),deltaY:zoom?-53:0,ctrlKey:zoom,bubbles:true,cancelable:true,clientX:r.x+r.width*.45,clientY:r.y+r.height*.5}));
      const now=await next(); frames.push(now-prev); prev=now;
    }
    await next();
    const after=[c.dataset.zoom,c.dataset.scrollX,c.dataset.scrollY];
    frames.sort((a,b)=>a-b);
    return {draws:window.perf.draw,n,before,after,median:+frames[Math.floor(n*.5)].toFixed(1),p95:+frames[Math.ceil(n*.95)-1].toFixed(1),max:+frames[n-1].toFixed(1)};
  },[stage,n]);
  report.zoomFrames=await frame('zoom',14);
  report.scrollFrames=await frame('scroll',18);
  assert.notEqual(report.zoomFrames.before[0],report.zoomFrames.after[0]);
  assert.notEqual(report.scrollFrames.before[1],report.scrollFrames.after[1]);
  await pause(160);
  const r=await canvas.boundingBox();
  const old=await rev();
  await page.evaluate(()=>window.perf.draw=0);
  await page.evaluate(()=>window.perf.cached=0);
  await page.keyboard.down(mod);
  await page.mouse.move(r.x+r.width*.33,r.y+r.height*.41);
  await page.mouse.down();
  await page.mouse.move(r.x+r.width*.55,r.y+r.height*.63,{steps:6});
  await page.mouse.up();
  await page.keyboard.up(mod);
  await settle();
  Object.assign(report,await page.evaluate(()=>({boxMs:Math.round(performance.now()-window.perf.box),boxDraws:window.perf.draw,boxCached:window.perf.cached})));
  console.log('after-box',JSON.stringify(report),await page.getByLabel('显示所选音符').isEnabled());
  assert.equal(await page.getByLabel('显示所选音符').isEnabled(),true);
  await page.evaluate(()=>window.perf.draw=0);
  await page.keyboard.press('ArrowUp');
  await settle();
  assert.notEqual(await rev(),old);
  Object.assign(report,await page.evaluate(()=>({editMs:Math.round(performance.now()-window.perf.edit),editDraws:window.perf.draw})));
  if (process.env.NEO_PLAY) {
    await page.evaluate(()=>{window.perf.cached=0;window.perf.draw=0;});
    await page.keyboard.press('Space');
    await pause(1250);
    await page.keyboard.press('Space');
    await settle();
    Object.assign(report,await page.evaluate(()=>({playDraws:window.perf.draw,playCached:window.perf.cached})));
  }
  assert.deepEqual(errors,[]);
  console.log('RESULT',JSON.stringify(report));
  if(session){
    const {profile}=await session.send('Profiler.stop');
    const top=profile.nodes.sort((a,b)=>b.hitCount-a.hitCount).slice(0,20).map(n=>[n.hitCount,n.callFrame.functionName,n.callFrame.columnNumber]);
    console.log('CPU',JSON.stringify(top));
    await mkdir(path.join(process.cwd(),'.qa'), {recursive:true});
    await writeFile(path.join(process.cwd(),'.qa','roll-'+count+'.cpuprofile'),JSON.stringify(profile));
  }
}catch(error){
  console.error('test failure',error.message,errors);
  if(page)console.error(await page.evaluate(()=>({view:document.querySelector('.editor-panels')?.dataset.view,canvas:{...document.querySelector('.piano-viewport canvas')?.dataset},alerts:document.body.innerText.slice(-130)})).catch(()=>null));
  throw error;
}finally{
  await app?.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(window=>window.destroy())).catch(()=>{});
  await app?.close().catch(()=>{});
}

