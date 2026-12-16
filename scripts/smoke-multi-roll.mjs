// Development-only Electron acceptance: real pointer events, shortcuts and saved NBSX round trips.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, strFromU8, zipSync, unzipSync } from 'fflate';
import { _electron as electron } from 'playwright';

const profile=await mkdtemp(path.join(os.tmpdir(),'neonbs-multi-'));
const filename=path.join(profile,'Multi roll.nbsx');
const ppq=960, now=new Date().toISOString();
const tracks=['Bass','Lead','Locked'].map((name,i)=>({
  id:'t'+i,name,color:['#ff6338','#17cbcd','#799f47'][i],instrumentId:'harp',
  volume:1,pan:0,muted:false,solo:false,locked:i===2
}));
const project={
  format:'nbsx',version:2,id:'multi-test',name:'Roll test',author:'',description:'',
  createdAt:now,modifiedAt:now,ppq,tempos:[{tick:0,bpm:120}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
  tracks,assets:[],instruments:[{id:'harp',name:'Harp',englishName:'Harp',block:'Air',color:'#70bba0',
    nbsIndex:0,rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
  patterns:tracks.map((t,i)=>({id:'p'+i,name:t.name,length:5760,notes:[
    {id:'n'+i,tick:[480,1920,960][i],duration:480,midi:[60,67,64][i],velocity:1,pan:0,detune:0,height:0}
  ]})),
  regions:tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'p'+i,start:i===1?1920:0,length:3840,offset:i===1?960:0,loop:false})),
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
  page.setDefaultTimeout(6500);
  page.on('pageerror',err=>errors.push(err.message));
  await app.evaluate(({BrowserWindow,dialog},name)=>{
    const window=BrowserWindow.getAllWindows()[0];
    window.unmaximize();
    window.setContentSize(1440,920);
    dialog.showSaveDialog=async()=>({canceled:false,filePath:name});
  },filename);
  const clip=i=>page.locator('[data-testid="region"][data-region-id="r'+i+'"]');
  const choose=page.getByLabel('钢琴卷帘写入片段');
  const canvas=page.locator('.piano-viewport > canvas[data-roll-regions]');
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const clickRegion=async(i,shift=false)=>clip(i).click({modifiers:shift?['Shift']:[]});
  await clickRegion(0);
  await clickRegion(1,true);
  await choose.waitFor();
  assert.equal(await choose.inputValue(),'r1');
  assert.equal(await canvas.getAttribute('data-roll-notes'),'2');
  await page.keyboard.press(mod+'+Enter');
  await page.locator('.editor-panels[data-view="piano"]').waitFor();
  await settle();
  const point=async(tick,pitch)=>canvas.evaluate((el,[t,m])=>{
    const d=el.dataset,r=el.getBoundingClientRect();
    return {x:r.x+Number(d.keyboardWidth)+t*Number(d.zoom)/960-Number(d.scrollX),y:r.y+42+(127.5-m)*Number(d.rowHeight)-Number(d.scrollY)};
  },[tick,pitch]);
  const save=async(expected)=>{
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('menu','save'));
    let result;
    for (let i=0;i<45;i++){
      await pause(100);
      try{
        result=JSON.parse(strFromU8(unzipSync(new Uint8Array(await readFile(filename)))['project.json']));
        if (expected(result.patterns.map(p=>p.notes))) return result;
      }catch{}
    }
    throw Error('NBSX save mismatch: '+JSON.stringify(result?.patterns?.map(p=>p.notes.map(n=>[n.tick,n.midi,n.duration]))));
  };
  const revision=()=>page.locator('.studio').getAttribute('data-revision');
  const a=await point(480,60),b=await point(2880,67);
  assert.ok(b.x>a.x+15 && a.y>b.y);
  // A physical click at the absolute attack of B changes only B.
  await page.mouse.click(b.x+4,b.y);
  await page.keyboard.press('ArrowUp');
  await save(([a,b,c])=>a.length===1&&a[0].midi===60&&b.length===1&&b[0].midi===68&&b[0].tick===1920&&c[0].midi===64);
  await page.keyboard.press(mod+'+z');
  await settle();
  assert.equal(await canvas.getAttribute('data-roll-regions'),'2');
  // A real cross-track marquee and one command must make a single undo unit.
  await page.keyboard.down(mod);
  await page.mouse.move(a.x-3,b.y-7);
  await page.mouse.down();
  await page.mouse.move(b.x+10,a.y+7,{steps:9});
  await page.mouse.up();
  await page.keyboard.up(mod);
  await page.keyboard.press('ArrowUp');
  await save(([a,b,c])=>a[0].midi===61&&b[0].midi===68&&c[0].midi===64);
  await page.keyboard.press(mod+'+z');
  await save(([a,b,c])=>a[0].midi===60&&b[0].midi===67&&c[0].midi===64);
  // The default write target is B even where the clips overlap.
  await page.keyboard.press('p');
  const d=await point(2400,63);
  await page.mouse.click(d.x,d.y);
  const written=await save(([a,b,c])=>a.length===1&&b.length===2&&b.some(n=>n.midi===63&&n.tick===1440)&&c.length===1);
  assert.ok(!written.patterns.some(p=>p.notes.some(n=>n.id.startsWith('roll:'))));
  await page.keyboard.press(mod+'+z');
  await settle();
  await page.getByRole('button',{name:'分屏',exact:true}).click();
  await clickRegion(2,true);
  assert.equal(await canvas.getAttribute('data-roll-regions'),'3');
  assert.equal(await choose.inputValue(),'r2');
  await page.getByRole('button',{name:'钢琴卷帘',exact:true}).click();
  await settle();
  await canvas.focus();
  await page.keyboard.press(mod+'+a');
  await page.keyboard.press('ArrowUp');
  await save(([a,b,c])=>a[0].midi===61&&b[0].midi===68&&b.length===1&&c[0].midi===64&&c.length===1);
  const count=await revision();
  const lock=await point(960,64);
  await page.mouse.click(lock.x+5,lock.y);
  await settle();
  assert.equal(await revision(),count);
  assert.deepEqual(errors,[]);
  console.log('PASS Electron: multi-select, keyboard view, offset hit, cross-track marquee, undo, primary draw/save, lock, no virtual IDs saved.');
}catch(error){
  console.error('test failure',error.message,errors);
  if(page)console.error(await page.evaluate(()=>({view:document.querySelector('.editor-panels')?.dataset.view,canvas:{...document.querySelector('.piano-viewport canvas')?.dataset},alerts:document.body.innerText.slice(-280)})).catch(()=>null));
  throw error;
}finally{
  await app?.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(window=>window.destroy())).catch(()=>{});
  await app?.close().catch(()=>{});
}
