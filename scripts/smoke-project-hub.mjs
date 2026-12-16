import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const packaged = process.argv[2] && path.resolve(process.argv[2]);
const base = path.resolve('.local/project-hub-smoke');
await mkdir(base, { recursive: true });
const root = await mkdtemp(path.join(base, 'run-')), profile = path.join(root, 'profile');
const projectFile = path.join(root, '午夜变奏.nbsx');
const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
let app, page;
const errors = [];
async function launch(...files) {
  app = await electron.launch({ ...(packaged ? { executablePath: packaged } : {}), args: [...(packaged ? [] : ['.']), ...files, '--mute-audio', '--user-data-dir=' + profile], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
}
async function quit() {
  if (app) { await app.close(); app = undefined; }
}
const hub = () => page.getByRole('main', {name:'工程管理'});
const project = () => page.getByRole('textbox', {name:'工程名称'});
async function menu(group, item) {
  await page.getByRole('menuitem',{name:group,exact:true}).click();
  await page.getByRole('menuitem',{name:item}).click();
}
try {
  await launch();
  await hub().waitFor();
  const arrangement = page.locator('.arrangement-scroll');
  assert.equal(await arrangement.isVisible(), false, 'the project hub hides the editor');
  assert(await page.getByText('暂无最近工程',{exact:true}).isVisible());
  // Exercise the actual links and clipboard IPC without launching another app or changing the user's clipboard.
  await app.evaluate(({shell, clipboard}) => {
    globalThis.hubLinks = [];
    shell.openExternal = async url => { globalThis.hubLinks.push(url); };
    clipboard.writeText = value => { globalThis.hubCopied = value; };
  });
  await hub().getByRole('link',{name:'GitHub 仓库'}).click();
  await hub().getByRole('button',{name:'QQ 交流群'}).click();
  const qq = page.getByRole('dialog',{name:'QQ 交流群'});
  await qq.waitFor();
  const image = qq.getByRole('img', { name: '使用 QQ 扫码加入群聊' });
  await image.evaluate(el => el.decode());
  assert.equal(await image.evaluate(el => el.naturalWidth), 1284);
  await qq.getByRole('button',{name:'复制群号'}).click();
  await qq.getByText('群号已复制').waitFor();
  assert.equal(await app.evaluate(() => globalThis.hubCopied), '577196731');
  await qq.getByRole('link',{name:'打开加群链接'}).click();
  assert.deepEqual(await app.evaluate(() => globalThis.hubLinks), ['https://github.com/betacarr/NeoNoteBlockStudio','https://qm.qq.com/q/7ETEVRou4g']);
  await page.keyboard.press('Escape');
  await qq.waitFor({state:'hidden'});
  assert(await hub().getByRole('button',{name:'QQ 交流群'}).evaluate(el => el === document.activeElement));
  await page.keyboard.press('Alt');
  if (process.platform !== 'darwin') assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMenuBarVisible()), false);
  await app.evaluate(({dialog}) => {
    globalThis.hubOpenDialogs = 0;
    dialog.showOpenDialog = async () => { globalThis.hubOpenDialogs++; return { canceled:true, filePaths:[] }; };
  });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+o' : 'Control+o');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await app.evaluate(() => globalThis.hubOpenDialogs), 1);
  assert(await hub().isVisible());
  await page.getByRole('button',{name:'新建工程',exact:true}).click();
  assert.equal(await project().inputValue(),'未命名工程');
  const settingsButton = page.getByRole('button', { name: '设置', exact: true });
  const editorBounds = await arrangement.boundingBox();
  assert.ok(editorBounds?.width > 0 && editorBounds.height > 0);
  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await settings.waitFor();
  assert.deepEqual(await arrangement.boundingBox(), editorBounds, 'opening Settings must keep the workspace visible at its current size');
  assert(await arrangement.evaluate(el => !!el.closest('[inert]')), 'the visible editor must ignore input behind Settings');
  await settings.getByRole('button', { name: '操作与快捷键' }).click();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  assert(await settingsButton.evaluate(el => document.activeElement === el));
  assert.deepEqual(await arrangement.boundingBox(), editorBounds);
  assert.equal(await arrangement.evaluate(el => !!el.closest('[inert]')), false);
  await project().fill('午夜变奏'); await project().press('Enter');
  await app.evaluate(({dialog},filename)=> { dialog.showSaveDialog = async()=>({canceled:false,filePath:filename}); },projectFile);
  await menu('文件', /^保存工程/);
  await page.waitForFunction(()=>document.querySelector('.status-message').textContent.includes('已保存'));
  assert((await stat(projectFile)).size > 0);
  await quit(); await launch(); await hub().waitFor();
  const recent = () => page.getByRole('button',{name:/^午夜变奏\.nbsx/});
  await recent().waitFor();
  if(process.argv[3]) await page.screenshot({path:path.resolve(process.argv[3])});
  await recent().click();
  assert.equal(await project().inputValue(),'午夜变奏');
  await project().fill('保留这次修改'); await project().press('Enter');
  await menu('文件', /^最近工程/); await recent().click();
  await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'取消'}).click();
  await hub().getByRole('button',{name:/返回编辑/}).click();
  assert.equal(await project().inputValue(),'保留这次修改');
  await menu('编辑',/^撤销/);
  await menu('文件',/^最近工程/);
  assert.equal(await recent().count(),1);
  await rename(projectFile,projectFile+'.moved');
  await recent().click(); await page.getByRole('alert').filter({hasText:'找不到工程文件'}).waitFor();
  await page.getByRole('button',{name:'从最近工程移除 午夜变奏.nbsx'}).click();
  await page.getByText('暂无最近工程',{exact:true}).waitFor();
  await rename(projectFile+'.moved',projectFile);
  await quit(); await launch(projectFile);
  await project().waitFor();
  assert.equal(await project().inputValue(),'午夜变奏');
  assert.equal(await hub().count(),0);
  await menu('文件',/^最近工程/); await recent().waitFor();
  await page.getByRole('button',{name:'从最近工程移除 午夜变奏.nbsx'}).click();
  await page.getByText('暂无最近工程',{exact:true}).waitFor();
  assert((await stat(projectFile)).isFile());
  assert.deepEqual(errors,[]);
  console.log('Passed startup, menu visibility, blank project, persistence, reopening, cancel replacement, missing file, removal and direct file launch.');
} finally { await quit(); }
