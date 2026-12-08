import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const base = path.resolve('.local/agent-smoke');
await mkdir(base, { recursive: true });
const profile = await mkdtemp(path.join(base, 'project-'));
const file = path.join(profile, 'original.nbsx'), copy = path.join(profile, 'copy.nbsx');
const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.NBSX_DEV_URL;
delete env.ELECTRON_RUN_AS_NODE;
const client = new Client({ name: 'project-grants', version: '1' });
const errors = [];
let app, page;
async function launch(filename) {
  app = await electron.launch({ args: ['.', '--mute-audio', '--user-data-dir=' + profile, ...filename ? [filename] : []], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  if (filename) await page.locator('.studio[data-document-key="1"]').waitFor();
  else await page.getByRole('button', { name: '新建工程', exact: true }).click();
}
async function close() {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy()));
  await app.close();
  app = undefined;
}
const enabled = () => page.evaluate(async () => (await window.desktop.agent.status()).enabled);
async function open(filename) {
  const key = await page.locator('.studio').getAttribute('data-document-key');
  await app.evaluate(({ BrowserWindow, dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    BrowserWindow.getAllWindows()[0].webContents.send('menu', 'open');
  }, filename);
  await page.waitForFunction(old => document.querySelector('.studio').dataset.documentKey !== old, key);
}
try {
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [path.resolve('tools/neonbs-mcp/dist/index.mjs'), '--profile', profile] }));
  const guide = client.getInstructions();
  assert.match(guide, /neonbs_query_summary/);
  assert.match(guide, /local\.tick/);
  const uri = 'neonbs://guide';
  assert((await client.listResources()).resources.some(item => item.uri === uri));
  assert.equal((await client.readResource({ uri })).contents[0].text, guide);
  await launch();
  assert.equal(await enabled(), false);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: 'Agent 与音源' }).click();
  await page.locator('.agent-guide summary').click();
  assert.equal(await page.locator('.agent-guide p').textContent(), guide);
  await page.getByLabel('允许 Agent 控制').click();
  await page.getByRole('checkbox', { name: '允许 Agent 控制', checked: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await enabled(), true);
  await app.evaluate(({ BrowserWindow, dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    BrowserWindow.getAllWindows()[0].webContents.send('menu', 'save');
  }, file);
  await page.waitForFunction(() => document.querySelector('.status-message')?.textContent.includes('已保存'));
  assert.equal(await enabled(), true);
  const bytes = await readFile(file);
  await copyFile(file, copy);
  await close();
  await launch(file);
  assert.equal(await enabled(), true);
  const summary = await client.callTool({ name: 'neonbs_query_summary', arguments: {} });
  assert.equal(summary.structuredContent.data.id, await page.locator('.studio').getAttribute('data-project-id'));
  await open(copy);
  assert.equal(await enabled(), false, 'A file copy with the same ID must not inherit access');
  await open(file);
  assert.equal(await enabled(), true);
  await page.getByRole('button', { name: '断开', exact: true }).click();
  assert.equal(await enabled(), false);
  await close();
  await launch(file);
  assert.equal(await enabled(), false, 'Manual disconnect must persist');
  assert.deepEqual(await readFile(file), bytes);
  assert.deepEqual(errors, []);
  console.log('Agent guide, first save, restart, switch, copied file, disconnect and unchanged project passed');
} finally {
  await client.close();
  if (app) await close();
}
