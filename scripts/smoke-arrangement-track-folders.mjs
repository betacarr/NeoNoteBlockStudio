import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { _electron as electron } from 'playwright'; import { createServer } from 'vite';
const server = await createServer({ server: { host: '127.0.0.1', port: 0 } }); await server.listen();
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
const env={...process.env,NBSX_TEST_USER_DATA:profile,NBSX_DEV_URL:server.resolvedUrls.local[0]};delete env.ELECTRON_RUN_AS_NODE;
const errors=[];
const launch=async()=>{const app=await electron.launch({args:['.','--mute-audio','--user-data-dir='+profile,filename],env});
 const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.on('crash',()=>errors.push('crash'));
 page.setDefaultTimeout(8000);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1280,950));
 await page.locator('[data-testid=track-header]').first().waitFor();return [app,page]};
const visible=page=>page.locator('[data-testid=track-header]').evaluateAll(nodes=>nodes.map(n=>n.dataset.trackId));
const expectVisible=async(page,list)=>{
 await page.waitForFunction(ids=>JSON.stringify([...document.querySelectorAll('[data-testid=track-header]')].map(n=>n.dataset.trackId))===JSON.stringify(ids),list);
 assert.deepEqual(await visible(page),list);
 const dims=await page.evaluate(()=>{const hs=[...document.querySelectorAll('[data-testid=track-header]')],ls=[...document.querySelectorAll('.arrangement-lane')];return [ls.length,Math.max(0,...hs.map((h,i)=>ls[i]?Math.abs(h.getBoundingClientRect().top-ls[i].getBoundingClientRect().top):999))]});
 assert.equal(dims[0],list.length);assert.ok(dims[1]<=1,'list and timeline misalignment '+dims);
};
const decode=async()=>JSON.parse(strFromU8(unzipSync(await readFile(filename))['project.json']));
let app,page;
try{
 [app,page]=await launch();
 const id=i=>'track-'+i;
 const initial=[0,1,2,3,4,5].map(id), grouped=[0,2,1,3,4,5].map(id);
 assert.equal(await page.getByRole('checkbox',{name:'勾选分组轨道 Track 4'}).count(),0);
 await page.getByRole('checkbox',{name:'勾选分组轨道 Track 0'}).check();await page.getByRole('checkbox',{name:'勾选分组轨道 Track 2'}).check();
 await page.getByTestId('create-arrangement-group').click();await expectVisible(page,grouped);
 await page.getByRole('button',{name:'折叠分组 分组 1'}).click();await expectVisible(page,[0,1,3,4,5].map(id));
 await page.getByRole('button',{name:'展开分组 分组 1'}).click();await expectVisible(page,grouped);
 const head=i=>page.locator('[data-testid=track-header][data-track-id="track-'+i+'"]');
 await page.getByRole('button',{name:'移动轨道 Track 2',exact:true}).dragTo(head(0),{targetPosition:{x:80,y:4}});await expectVisible(page,[2,0,1,3,4,5].map(id));
 await page.keyboard.press('Meta+z');await expectVisible(page,grouped);
 await page.getByRole('button',{name:'移动分组 分组 1'}).dragTo(head(3),{targetPosition:{x:80,y:48}});await expectVisible(page,[1,3,0,2,4,5].map(id));
 const rowMove=page.getByRole('button',{name:'移动轨道 Track 3',exact:true});
 await rowMove.focus();await page.keyboard.press('ArrowUp');await expectVisible(page,[3,1,0,2,4,5].map(id));
 await head(2).click({button:'right'});await page.getByRole('textbox',{name:'分组名称'}).fill('回声轨');
 await page.getByRole('textbox',{name:'分组名称'}).press('Enter');
 await page.getByRole('button',{name:'折叠分组 回声轨'}).click();const collapsed=[3,1,0,4,5].map(id);
 await expectVisible(page,collapsed);
 await page.keyboard.press('Meta+s');
 for(let i=0;i<45;i++){if((await decode()).arrangementTrackGroups?.[0]?.name==='回声轨')break;await page.waitForTimeout(100)}
 const manifest=await decode();
 assert.equal(manifest.arrangementTrackGroups[0].name,'回声轨');assert.equal(manifest.arrangementTrackGroups[0].collapsed,true);
 assert.deepEqual(manifest.regions,regions);assert.equal(manifest.tracks.find(t=>t.id===id(5)).parentTrackId,id(4));
 await app.close();[app,page]=await launch();await expectVisible(page,collapsed);
 await head(0).click({button:'right'});await page.getByRole('menuitem',{name:'解组（保留轨道）'}).click();await expectVisible(page,[3,1,0,2,4,5].map(id));
 assert.deepEqual(errors,[]);
 console.log('PASS macOS Electron group/expand/collapse, native member and whole-group drag, keyboard step and Undo, rename, NBSX save/reopen/ungroup; timeline row alignment <=1px.');
}finally{if(app)await app.close();await server.close()}
