import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';

const out = path.resolve('.local/obsidian');
await mkdir(out, {recursive:true});
const profile = await mkdtemp(path.join(os.tmpdir(), 'neonbs-obsidian-'));
const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
const app = await electron.launch({args:['.', '--mute-audio', '--user-data-dir='+profile],env});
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
  await page.getByRole('menuitem',{name:'帮助',exact:true}).click();
  await page.getByRole('menuitem',{name:'打开示例工程 · 欢乐颂'}).click();
  const shot = async name => { await delay(380); await page.screenshot({path:path.join(out,name+'.png')}); };
  const menu = () => page.getByRole('menuitem',{name:'视图',exact:true}).click();
  const escape = () => page.keyboard.press('Escape');
  const style = (selector,property) => page.locator(selector).first().evaluate((el,key)=>getComputedStyle(el)[key],property);
  const checkBar = async () => {
    const bad = await page.locator('.studio-topbar').evaluate(bar => {
      const rect = bar.getBoundingClientRect();
      const groups = ['.brand','.studio-menu','.edit-tools','.transport','.output-controls','.utility-tools'];
      const boxes = groups.map(sel=>bar.querySelector(sel).getBoundingClientRect());
      return groups.filter((_,i)=>boxes[i].top < rect.top || boxes[i].bottom > rect.bottom ||
        boxes[i].right > rect.right || (i && boxes[i].left < boxes[i-1].right-1));
    });
    assert.deepEqual(bad,[]);
    assert.ok(await page.getByRole('slider',{name:'总音量',exact:true}).isVisible());
  };
  await page.locator('.region').first().waitFor();
  await delay(420);
  await checkBar();
  const topBlur = () => page.locator('.studio-topbar').evaluate(el=>getComputedStyle(el,'::before').backdropFilter);
  assert.equal(await topBlur(),'blur(22px)');
  for(const sel of ['.library','.inspector','.status-bar']) {
    assert.equal(await style(sel,'backdropFilter'),'blur(22px)',sel);
    assert.equal(await style(sel,'borderRadius'),'20px',sel);
  }
  assert.equal(await style('.region','borderRadius'),'4px');
  assert.equal(await style('.piano-viewport','backdropFilter'),'none');
  await shot('studio');
  await menu();
  await page.getByRole('menuitem',{name:'命令面板…',exact:true}).click();
  await shot('palette');
  assert.equal(await style('.command-palette','padding'),'4px');
  assert.equal(await style('.command-palette button','height'),'27px');
  await escape();
  await menu();
  await shot('menu');
  assert.equal(await style('.menu-items','backdropFilter'),'blur(32px)');
  assert.equal(await style('.menu-items','padding'),'4px');
  assert.equal(await style('.menu-items button','height'),'27px');
  await page.getByRole('menuitemcheckbox',{name:/混音器/}).click();
  await page.locator('.play-button').click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.mixer-stereo [role=meter]')].some(el=>Number(el.getAttribute('aria-valuenow'))>0));
  await page.screenshot({path:path.join(out,'meters.png')});
  await page.getByRole('button',{name:'停止并回到起点',exact:true}).click();
  await page.locator('.mixer-channel-buttons').nth(0).locator('button').first().click();
  await page.locator('.mixer-channel-buttons').nth(1).locator('button').last().click();
  await page.locator('.region').first().click({position:{x:25,y:12}});
  await shot('mixer');
  assert.equal(await style('.mixer-channel-buttons button:first-child[aria-pressed=true]','backgroundColor'),'rgba(224, 90, 84, 0.2)');
  assert.equal(await style('.mixer-channel-buttons button:nth-child(2)[aria-pressed=true]','backgroundColor'),'rgb(246, 247, 249)');
  const fader = page.locator('.mixer-master input[type=range]');
  const box = await fader.boundingBox();
  await page.mouse.click(box.x+12,box.y+box.height*.6);
  assert.ok(Number(await fader.inputValue()) < 35);
  assert.equal(await page.locator('.mixer-master .mixer-scale > span').count(),6);
  assert.equal(await page.locator('.mixer-stereo [role=meter]').count(),2);
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await shot('settings');
  // Simulate a running window after a rebuild removed its old lazy chunks.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setBlockedURLs', { urls: ['*LiquidGlassAppearance*'] });
  await page.getByRole('button',{name:'外观',exact:true}).click();
  await page.getByRole('switch',{name:'启用 Liquid Glass'}).waitFor();
  await page.getByRole('button',{name:'工程与保存',exact:true}).click();
  await page.getByRole('button',{name:'外观',exact:true}).click();
  await escape();
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('switch',{name:'启用 Liquid Glass'}).click();
  await cdp.send('Network.setBlockedURLs', { urls: [] });
  await escape();
  await menu();
  await shot('liquid');
  assert.match(await style('.menu-items .liquid-glass-backdrop','backdropFilter'),/url.*blur\(32px\)/);
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-transparency',value:'reduce'}]});
  await shot('reduced');
  assert.equal(await style('.menu-items','backdropFilter'),'none');
  assert.equal(await topBlur(),'none');
  assert.equal(await style('.menu-items','backgroundColor'),'rgb(12, 13, 16)');
  assert.equal(await page.locator('.liquid-glass-backdrop').count(),0);
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]});
  await delay(250);
  assert.equal(await style('.menu-items','backdropFilter'),'none');
  await cdp.send('Emulation.setEmulatedMedia',{features:[]});
  await escape();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1000,740));
  await shot('compact');
  await checkBar();
  const arrangementFilter = page.getByLabel('编曲区乐器筛选', { exact: true });
  const mixerFilter = page.getByLabel('混音器乐器筛选', { exact: true });
  for (const filter of [arrangementFilter, mixerFilter]) {
    await filter.click();
    const picker = await filter.evaluate(el => {
      const style = getComputedStyle(el, '::picker(select)');
      return [el.matches(':open'), style.backgroundColor, style.backdropFilter, style.borderRadius];
    });
    assert.deepEqual(picker, [true, 'rgba(31, 32, 38, 0.88)', 'blur(32px)', '14px']);
    await escape();
    assert.equal(await filter.inputValue(), '');
  }
  await arrangementFilter.click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.notEqual(await arrangementFilter.inputValue(), '');
  assert.equal(await mixerFilter.inputValue(), await arrangementFilter.inputValue());
  await page.getByLabel('清除混音器乐器筛选', { exact: true }).click();
  assert.equal(await arrangementFilter.inputValue(), '');
  const strip = await page.locator('.mixer-channel-buttons').first().boundingBox();
  const bar = await page.locator('.status-bar').boundingBox();
  assert.ok(strip.y+strip.height <= bar.y);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
  await shot('zoom');
  await checkBar();
  assert.ok(await page.locator('.studio-topbar').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
  assert.deepEqual(errors,[]);
  console.log('Obsidian workspace, palette, mixer, glass, accessibility and small window passed');
} catch(error) {
  await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});
  await app.close().catch(()=>{});
}
