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
const baseline=process.argv.includes('--baseline'),delay=ms=>new Promise(r=>setTimeout(r,ms));
let app,page;
try {
 [app,page]=await launch();assert.equal(page.url(),'nbsx://app/index.html');
 const mod=process.platform==='darwin'?'Meta':'Control';
 const region=i=>page.locator('[data-region-id="r'+i+'"]');
 const fold=()=>page.getByTestId('track-folder-header').getByRole('button',{name:/折叠分组/});
 const expand=()=>page.getByTestId('track-folder-header').getByRole('button',{name:/展开分组/});
 const domCount=()=>page.getByTestId('region').count();
 const readIds=async()=>new Set((await decode()).regions.map(r=>r.id));
 const savedCount=async(n,verify=()=>true)=>{
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('menu','save'));
  for(let i=0;i<45;i++){const doc=await decode();if(doc.regions.length===n&&verify(doc))return n;await delay(50)}
  const doc=await decode();assert.ok(verify(doc),'expected project state is not on disk');return doc.regions.length;
 };
 const undo=async()=>{await page.keyboard.press(mod+'+z');await page.waitForFunction(()=>document.querySelectorAll('[data-testid=region]').length===19);};
 const expectedHidden=['r0','r1','r2'];
 const select=async i=>{await region(i).click({position:{x:12,y:20}});await region(i).evaluate(e=>e.focus({preventScroll:true}));};
 await select(0);await fold().click();await expand().waitFor();await expand().focus();await delay(140);
 assert.equal(await domCount(),19);
 assert.equal(await page.locator('.arrangement-lane .region.selected').count(),0);
 await page.keyboard.press('Backspace');await delay(175);
 const a=await savedCount(baseline?21:22,doc=>doc.arrangementTrackGroups[0]?.collapsed===true);
 if(!baseline)assert.equal(a,22);
 console.log('selected child → folded → folder Backspace: 22 → '+a);
 if(baseline&&a<22)await undo();
 await select(3);await page.keyboard.press(mod+'+a');
 const picked=await page.locator('.arrangement-lane .region.selected').count();
 assert.equal(picked,19);
 await page.keyboard.press('Backspace');await delay(175);
 const b=await savedCount(baseline?0:3);
 assert.equal(b,baseline?0:3);
 console.log('folded → outside clip → Ctrl/Cmd+A visible '+picked+' → Backspace: 22 → '+b);
 if(!baseline)assert.deepEqual([...await readIds()].sort(),expectedHidden);
 await undo();assert.equal(await savedCount(22),22);console.log('Undo restores all 22');
 if(!baseline){
   const header=i=>page.locator('[data-testid="track-header"][data-track-id="track-'+i+'"]');
   const rowName=i=>header(i).locator('.track-name-button');
   await rowName(3).click();await rowName(4).click({modifiers:[mod]});await rowName(4).click({modifiers:[mod]});
   assert.equal(await page.locator('.track-header.selection-track').count(),1);
   assert.ok(await header(3).evaluate(e=>e.classList.contains('active')));
   assert.ok(await rowName(4).evaluate(e=>document.activeElement===e));
   await page.keyboard.press('Backspace');await delay(125);assert.equal(await savedCount(22),22);
   assert.equal((await decode()).tracks.length,22);assert.equal(await header(4).count(),1);
   await header(3).getByRole('button',{name:'M',exact:true}).click();
   await page.keyboard.press('Backspace');await delay(125);assert.equal(await savedCount(22),22);
   assert.equal((await decode()).tracks.length,22);assert.ok((await readIds()).has('r3'));
   console.log('deselected B retains keyboard focus but no track deletion; Backspace on mute button no clip deletion');
   await expand().click();
   await select(0);
   const filter=page.locator('.arrangement-heading .track-instrument-filter select');
   await filter.selectOption('bell');assert.equal(await domCount(),1);
   // Focus a non-editable folder result does not work if filter hides its children;
   // focus blank arrangement itself to exercise the shared transaction guard.
   await page.locator('.arrangement-scroll').evaluate(e=>{e.tabIndex=0;e.focus({preventScroll:true})});
   await page.keyboard.press('Backspace');assert.equal(await savedCount(22),22);
   await select(21);await page.keyboard.press(mod+'+a');assert.equal(await page.locator('.arrangement-lane .region.selected').count(),1);
   await page.keyboard.press('Delete');assert.equal(await savedCount(21),21);assert.ok(!(await readIds()).has('r21'));
   console.log('instrument filter: hidden stale region protected; visible bell-only selection/delete works');
   // Unfiltered select-all excludes a locked target without blocking other vocals.
   await filter.selectOption('');
   await header(4).click({button:'right'});await page.getByRole('menuitem',{name:'删除轨道',exact:true}).click();
   assert.equal(await savedCount(20,doc=>doc.tracks.length===21),20);
   await page.keyboard.press(mod+'+z');await header(4).waitFor();assert.equal(await savedCount(21,doc=>doc.tracks.length===22),21);
   console.log('explicit right-click Delete Track still acts on exactly that track and is undoable');
   await header(20).locator('button[title="锁定"]').click();
   await select(3);await page.keyboard.press(mod+'+a');
   assert.equal(await page.locator('[data-region-id="r20"].selected').count(),0);
   await page.keyboard.press('Backspace');const remaining=await savedCount(1);assert.equal(remaining,1);
   assert.deepEqual([...await readIds()],['r20']);
   // Isolate an audio case from the MIDI scenario, keeping the same synthetic profile.
   await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy()});await app.close();
   const template=sample.tracks[0];
   sample.tracks.push({...template,id:'stem-root',name:'Stem parent',kind:'audio',audioGroup:{sourceClipId:'source-wav',collapsed:true}},
     {...template,id:'stem-child',name:'Stem child',kind:'audio',parentTrackId:'stem-root'},
     {...template,id:'audible-audio',name:'Visible audio',kind:'audio'});
   const wav=Buffer.alloc(44+76800);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
   wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(48000,24);wav.writeUInt32LE(96000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
   wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
   sample.assets.push({id:'fixture-wav',name:'Fixture.wav',mime:'audio/wav',data:wav.toString('base64')});
   sample.audioClips=[{id:'audio-hidden',trackId:'stem-child',assetId:'fixture-wav',name:'Hidden',start:0,offsetSeconds:0,durationSeconds:.75},
     {id:'audio-visible',trackId:'audible-audio',assetId:'fixture-wav',name:'Visible',start:0,offsetSeconds:0,durationSeconds:.75}];
   await writeFile(filename,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),'project.json':strToU8(JSON.stringify(sample))}));
   [app,page]=await launch();
   const audio=id=>page.locator('[data-audio-clip-id="'+id+'"]');
   assert.equal(await audio('audio-hidden').count(),0);
   await audio('audio-visible').click({position:{x:11,y:17}});
   await page.keyboard.press(mod+'+a');await page.keyboard.press('Backspace');
   await page.keyboard.press(mod+'+s');
   for(let i=0;i<40;i++){if((await decode()).audioClips?.length===1)break;await delay(60)}
   assert.deepEqual((await decode()).audioClips.map(c=>c.id),['audio-hidden']);
   console.log('locked MIDI clip is excluded; audio Cmd/Ctrl+A deletion preserves collapsed stem child');

 }
 assert.deepEqual(errors,[]);
}finally{if(app){try{await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy()});}catch{}await app.close()}await server.close();}
