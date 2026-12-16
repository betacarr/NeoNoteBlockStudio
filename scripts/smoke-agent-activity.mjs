import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { _electron as electron } from 'playwright';

// Capture the real compositor only on request. No audio, user profile or external project.
const record = process.argv.includes('--record');
const layoutDemo = record && process.argv.includes('--layouts');
const out = path.resolve('.local/agent-activity');
await mkdir(out, {recursive:true});
const profile = await mkdtemp(path.join(os.tmpdir(), 'neonbs-activity-'));
const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
const app = await electron.launch({args:['.', '--mute-audio', '--user-data-dir='+profile],env});
const client = new Client({name:'activity-smoke',version:'1'});
const transport = new StdioClientTransport({command:process.execPath,
  args:[path.resolve('tools/neonbs-mcp/dist/index.mjs'),'--profile',profile]});
const call = async (name,args={}) => (await client.callTool({name:'neonbs_'+name,arguments:args})).structuredContent;
async function ok(name,args) {
  const result = await call(name,args);
  assert.ok(result?.ok, name+' '+JSON.stringify(result));
  return result;
}
async function screencast(page) {
  if (!record) return async () => {};
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({sessionId,data,metadata}) => {
    void cdp.send('Page.screencastFrameAck',{sessionId}).catch(()=>{});
    const time = metadata.timestamp;
    const file = 'frame-'+frames.length+'.jpg';
    frames.push({file,time,saved:writeFile(path.join(profile,file),Buffer.from(data,'base64'))});
  });
  await cdp.send('Page.startScreencast',{format:'jpeg',quality:92,everyNthFrame:1});
  return async () => {
    await cdp.send('Page.stopScreencast');
    await Promise.all(frames.map(f=>f.saved));
    assert.ok(frames.length > 30);
    // Keep the last composite in each output interval, including the final frame
    // before a static pause, so fast requests never appear stuck in progress.
    const slots = new Map();
    for (const f of frames) {
      const index = Math.round((f.time-frames[0].time)*25);
      slots.set(index,{file:f.file,time:index/25});
    }
    const timeline = [...slots.values()];
    const manifest = timeline.map((f,i) => 'file '+f.file+'\nduration '+((timeline[i+1]?.time ?? f.time+.8)-f.time).toFixed(5)).join('\n');
    await writeFile(path.join(profile,'frames.txt'),manifest+'\nfile '+frames.at(-1).file+'\n');
    const encode = args => execFileSync('ffmpeg',['-loglevel','error','-y',...args],{cwd:profile,windowsHide:true});
    const name = layoutDemo ? 'layouts' : 'demo';
    const mp4 = path.join(out,name+'.mp4');
    encode(['-f','concat','-safe','0','-i','frames.txt','-an','-vf','fps=25,scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v','libx264','-pix_fmt','yuv420p','-crf','16','-movflags','+faststart',mp4]);
    encode(['-i',mp4,'-an','-filter_complex','fps=13,scale=920:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer',path.join(out,name+'.gif')]);
    console.log('Captured',frames.length,'frames in',out);
  };
}
let page;
try {
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
  await app.evaluate(({BrowserWindow})=>{
    const w=BrowserWindow.getAllWindows()[0];
    w.unmaximize();
    w.setContentSize(1360,940);
  });
  await page.getByRole('button',{name:'新建工程',exact:true}).click();
  await client.connect(transport);
  await page.evaluate(()=>window.desktop.agent.enable(true));
  const initial = (await ok('query_summary')).data;
  const {sessionId,ppq:q} = initial;
  let {revision} = initial;
  const ctx = () => ({sessionId,baseRevision:revision});
  const mutate = async (tool,args={}) => {
    const reply = await ok(tool,{...ctx(),...args});
    assert.equal(reply.revision,++revision);
    return reply;
  };
  const {id:regionId,trackId,patternId} = initial.regions[0];
  const opener = page.locator('.agent-indicator [aria-label="Agent 活动记录"]');
  const panel = page.locator('.agent-activity-panel');
  const button = name => panel.getByRole('button',{name,exact:true});
  const canvasState = state => page.locator('canvas[data-agent-activity="'+state+'"]').waitFor();
  const shot = async name => page.screenshot({path:path.join(out,name+'.png')});
  const hold = ms => delay(record ? ms : Math.min(330,ms));
  for (let i=0; i<5; i++) await page.getByRole('button',{name:'放大钢琴卷帘',exact:true}).click();
  // Zoom keeps the viewport center fixed. Return to the start before recording.
  await page.locator('.piano-viewport canvas').hover();
  await page.mouse.wheel(-5000,0);
  await delay(180);
  await page.mouse.move(20,80);
  await delay(450);
  let finish = layoutDemo ? null : await screencast(page);
  await hold(380);
  await opener.click();
  await panel.waitFor();
  const switchLayout = async (name,layout) => {
    await button('切换日志布局').click();
    await hold(360);
    await button(name).click();
    await page.locator('.agent-activity-panel[data-layout="'+layout+'"]').waitFor();
    await hold(440);
  };
  assert.equal(await panel.getAttribute('data-layout'),'floating');
  const work = page.locator('.center-workspace');
  const base = await work.boundingBox();
  const float = await panel.boundingBox();
  assert.ok(float.width<390 && float.height<440);
  const title = panel.locator('h2');
  const dragAt = await title.boundingBox();
  await page.mouse.move(dragAt.x+12,dragAt.y+9);
  await page.mouse.down();
  await page.mouse.move(dragAt.x-112,dragAt.y-49,{steps:12});
  await page.mouse.up();
  assert.ok((await panel.boundingBox()).x < float.x-100);
  await title.dblclick();
  await switchLayout('下边栏','bottom');
  const resize = panel.getByRole('separator');
  const height = +(await resize.getAttribute('aria-valuenow'));
  await resize.press('ArrowUp');
  assert.equal(+(await resize.getAttribute('aria-valuenow')),height+20);
  await resize.press('ArrowDown');
  await resize.evaluate(el=>el.blur());
  await page.mouse.move(24,60);
  await hold(600);
  const dock = await panel.boundingBox(), capsule = await opener.boundingBox();
  assert.ok(capsule.y >= dock.y + dock.height && capsule.y+capsule.height <= await page.evaluate(()=>innerHeight),
    'The docked activity panel must leave the Agent controls visible');
  await shot('panel');
  // Identical-pitch diagnostic markers, including two distinct onsets in the same game tick.
  const notes = [1,2,3,4,5,6].map(i=>({tick:i*q/2,midi:57,duration:q/4}));
  const add = {patternId,notes};
  const preview = await ok('transact',{...ctx(),dryRun:true,commands:[{cmd:'note.add',args:add}]});
  assert.equal(preview.revision,revision);
  await canvasState('preview');
  await shot('preview');
  await hold(1100);
  const ids = (await mutate('note_add',add)).results[0].created;
  await canvasState('edit');
  await hold(300);
  await shot('added');
  await hold(800);
  const updates = ids.map((noteId,i)=>({noteId,patch:{tick:(i+1)*q/2+Math.floor(q*.22)}}));
  await mutate('note_update',{patternId,updates});
  await page.waitForFunction(()=>[...document.querySelectorAll('canvas')].some(el=>
    el.dataset.agentActivity==='edit' && +el.dataset.agentActivityProgress>0 && +el.dataset.agentActivityProgress<1));
  await button('查看修改前后').click();
  await hold(1150);
  await mutate('note_quantize',{patternId,noteIds:ids,step:q/2});
  await hold(1050);
  await mutate('transact',{commands:[
    {cmd:'tempo.set',args:{bpm:100}},
    {cmd:'tempo.add',args:{at:4*q,bpm:150}},
    {cmd:'region.move',args:{regionId,start:q*2}},
  ]});
  await page.locator('.agent-workspace-fx.delta').waitFor();
  await hold(260);
  await shot('transaction');
  await delay(950);
  await ok('query_notes',{trackId,range:{start:q*2,end:q*9}});
  await canvasState('scan');
  await hold(1050);
  const missing = await call('transact',{...ctx(),commands:[
    {cmd:'region.move',args:{regionId,start:0}},
    {cmd:'note.update',args:{patternId,updates:[{noteId:'missing',patch:{tick:0}}]}},
  ]});
  assert.equal(missing.code,'NOT_FOUND');
  await panel.locator('.agent-activity-record[data-status=rollback]').first().waitFor();
  await hold(1200);
  await mutate('note_add',{patternId,notes:[{tick:q+1,midi:58,duration:q/3}]});
  await hold(990);
  const game = await ok('query_gameTicks',{targetTps:20,trackId});
  assert.equal(game.revision,revision);
  assert.ok(game.data.collisionGameTicks>0);
  await hold(550);
  await button('查看游戏刻').click();
  const ruler = page.getByTestId('agent-game-tick-ruler');
  await ruler.waitFor();
  await hold(700);
  const collision = ruler.locator('[data-collision=true]').first();
  await collision.getByTestId('agent-game-tick-marker').hover();
  await collision.getByTestId('agent-game-tick-tooltip').waitFor();
  await hold(1350);
  await shot('game');
  await switchLayout('悬浮窗','floating');
  assert.deepEqual(await work.boundingBox(),base);
  await page.mouse.move(10,90);
  await shot('floating');
  if (layoutDemo) {
    finish = await screencast(page);
    await hold(900);
    const at = await title.boundingBox();
    await page.mouse.move(at.x+10,at.y+10);
    await page.mouse.down();
    await page.mouse.move(at.x-200,at.y-137,{steps:28});
    await page.mouse.up();
    await hold(600);
  }
  await panel.locator('.agent-activity-record').first().click();
  await button('查看游戏刻').click();
  await hold(800);
  await shot('detail');
  await switchLayout('右侧栏','side');
  assert.ok((await work.boundingBox()).width<base.width);
  await panel.locator('.agent-activity-game').waitFor();
  await button('收起活动详情').click();
  await hold(750);
  await shot('side');
  if (layoutDemo) {
    await switchLayout('下边栏','bottom');
    await hold(800);
    await switchLayout('悬浮窗','floating');
    await hold(800);
    await finish();
    await switchLayout('右侧栏','side');
  }
  const resizeWindow = (width,height) => app.evaluate(({BrowserWindow},size)=>
    BrowserWindow.getAllWindows()[0].setContentSize(...size),[width,height]);
  await resizeWindow(1100,720);
  await page.waitForFunction(()=>innerWidth<=1280 && document.querySelector('.agent-activity-panel').getBoundingClientRect().width===336);
  await shot('narrow-side');
  assert.equal(await page.locator('.inspector').isVisible(),false);
  await resizeWindow(1360,940);
  await page.locator('.inspector').waitFor();
  await button('折叠活动面板').click();
  assert.deepEqual(await work.boundingBox(),base);
  await opener.click();
  assert.equal(await panel.getAttribute('data-layout'),'side');
  await switchLayout('下边栏','bottom');
  if (!layoutDemo) await finish();
  await page.getByTestId('agent-game-tick-close').click();
  await ruler.waitFor({state:'hidden'});
  await panel.getByLabel('活动主题').selectOption('errors');
  assert.equal(await panel.locator('.agent-activity-record').count(),1);
  await panel.getByLabel('活动主题').selectOption('all');
  const search = panel.getByLabel('搜索活动记录');
  await search.fill('query.gameTicks');
  await search.press('Space');
  assert.equal(await search.inputValue(),'query.gameTicks ');
  assert.equal(await panel.locator('.agent-activity-record').count(),1);
  await search.fill('');
  await button('查看技术 JSON').click();
  await panel.locator('pre').first().waitFor();
  await button('跟随').click();
  await page.locator('.arrangement-scroll').hover();
  await page.mouse.wheel(0,100);
  await button('恢复跟随').click();
  await button('静默').click();
  assert.equal((await ok('query_summary')).data.revision,revision);
  await mutate('history_undo');
  await canvasState('idle');
  await button('标准').click();
  await mutate('history_redo');
  await canvasState('edit');
  await page.emulateMedia({reducedMotion:'reduce'});
  await canvasState('idle');
  await mutate('history_undo');
  await delay(140);
  assert.equal(await page.locator('canvas[data-agent-activity=edit]').count(),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await button('折叠活动面板').click();
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  await page.getByRole('menuitemcheckbox',{name:/混音器/}).click();
  await page.locator('.mixer-strip').first().waitFor();
  await mutate('track_update',{trackId,patch:{volume:1.2,pan:.35}});
  await page.locator('.agent-workspace-fx.knob').first().waitFor();
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  await page.getByRole('menuitemcheckbox',{name:/混音器/}).click();
  const newTrack = (await mutate('track_create',{name:'UI test'})).results[0].created[0];
  await page.locator('.track-header[data-track-id="'+newTrack+'"]').waitFor();
  await mutate('track_delete',{trackId:newTrack});
  await page.locator('.agent-workspace-fx.removed').first().waitFor();
  await ok('transact',{...ctx(),dryRun:true,commands:[{cmd:'region.move',args:{regionId,start:0}}]});
  await page.locator('.agent-workspace-fx.preview').waitFor();
  assert.equal((await ok('query_summary')).data.revision,revision);
  await opener.click();
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'命令面板…',exact:true}).click();
  await page.getByLabel('搜索命令').fill('设置');
  await page.getByLabel('搜索命令').press('Enter');
  await page.getByRole('button',{name:'Agent 与音源'}).click();
  await page.getByLabel('工作区反馈').selectOption('silent');
  await page.getByLabel('本次运行保留').selectOption('100');
  await page.keyboard.press('Escape');
  assert.equal(await button('静默').getAttribute('aria-pressed'),'true');
  await button('活动设置').click();
  await button('清空活动记录').click();
  await button('清空').click();
  assert.equal(await panel.locator('.agent-activity-record').count(),0);
  await page.getByRole('button',{name:'收回控制权',exact:true}).click();
  await page.locator('.agent-capsule[data-state=revoked]').waitFor();
  assert.equal((await call('track_update',{...ctx(),trackId,patch:{volume:.5}})).code,'CONTROL_HELD');
  await panel.locator('.agent-activity-record[data-status=failed]').first().waitFor();
  assert.equal((await ok('query_summary')).data.revision,revision);
  await button('折叠活动面板').click();
  // Exercise the real preload and IPC handler, intercepting only the final OS write.
  await app.evaluate(({clipboard})=>{
    globalThis.targetCopies=[];
    clipboard.writeText=value=>globalThis.targetCopies.push(value);
  });
  async function copyLocation(locator, name, position) {
    await locator.click({button:'right',position});
    const item = page.getByRole('menuitem',{name:'复制 Agent 编辑位置',exact:true});
    await item.waitFor();
    await item.hover();
    await delay(240);
    await shot(name);
    await item.click();
    await item.waitFor({state:'hidden'});
    await page.locator('.status-message').getByText(/已复制 Agent 编辑位置/).waitFor();
    const text = await app.evaluate(()=>globalThis.targetCopies.pop());
    return JSON.parse(text.split('\n')[1]);
  }
  const target = await copyLocation(page.getByTestId('region').first(),'region-target');
  assert.equal(target.regionId,regionId);
  assert.equal(target.trackId,trackId);
  assert.equal(target.patternId,patternId);
  assert.equal(target.start,2*q);
  const header = await copyLocation(page.getByTestId('track-header').first(),'track-target');
  assert.equal(header.trackId,trackId);
  assert.equal(header.projectId,initial.id);
  assert.equal(header.regionId,undefined);
  const lane = await copyLocation(page.locator('.arrangement-lane').first(),'lane-target',{x:340,y:25});
  assert.equal(lane.trackId,trackId);
  assert.equal(lane.tick,10*q);
  assert.equal((await ok('query_summary')).data.revision,revision);
  assert.deepEqual(errors,[]);
  console.log('Agent activity smoke passed', {revision});
} catch(error) {
  await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await client.close().catch(()=>{});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});
  await app.close().catch(()=>{});
}
