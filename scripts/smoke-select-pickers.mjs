import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const args = process.argv.slice(2);
assert(args.length === 0 || (args.length === 2 && args[0] === '--packaged'),
  'Usage: node scripts/smoke-select-pickers.mjs [--packaged /path/to/NeoNBS]');
const executablePath = args.length ? path.resolve(args[1]) : undefined;
const base = path.resolve('.local/select-pickers');
await mkdir(base, { recursive: true });
const root = await mkdtemp(path.join(base, 'run-'));
const profile = path.join(root, 'profile');
const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
const report = { status: 'running', checks: [], rendererErrors: [] };
let app;
try {
  app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : ['.']), '--mute-audio', `--user-data-dir=${profile}`],
    env,
    timeout: 120000,
  });
  report.runtime = await app.evaluate(({ app }) => ({
    platform: process.platform, arch: process.arch, electron: process.versions.electron,
    packaged: app.isPackaged, profile: app.getPath('userData'),
  }));
  assert.equal(report.runtime.packaged, Boolean(executablePath));
  assert.equal(report.runtime.profile, profile);
  const page = await app.firstWindow({ timeout: 60000 });
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => report.rendererErrors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '新建工程', exact: true }).click();
  await page.locator('.piano-viewport canvas').waitFor();

  const inspect = select => select.evaluate(node => {
    const control = getComputedStyle(node);
    const picker = getComputedStyle(node, '::picker(select)');
    return {
      controlAppearance: control.appearance, pickerAppearance: picker.appearance,
      background: picker.backgroundColor, radius: picker.borderTopLeftRadius,
    };
  });
  const assertThemed = async select => {
    const style = await inspect(select);
    assert.equal(style.controlAppearance, 'base-select');
    assert.equal(style.pickerAppearance, 'base-select');
    assert(!['transparent', 'rgba(0, 0, 0, 0)'].includes(style.background), 'Picker should have a themed surface');
    assert(Number.parseFloat(style.radius) > 0, 'Picker should have themed rounding');
    return style;
  };
  const waitForOpen = () => page.locator('select:open').waitFor();
  const waitForClosed = () => page.locator('select:open').waitFor({ state: 'hidden' });
  const open = async (select, keyboard = false) => {
    if (keyboard) await select.press('Space');
    else await select.click();
    await waitForOpen();
    assert(await select.evaluate(node => node.matches(':open')));
  };
  const focused = control => control.evaluate(node => node === document.activeElement);
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
  const preference = (name, value) => page.waitForFunction(({ name, value }) =>
    JSON.parse(localStorage.getItem('nbsx-preferences'))?.[name] === value, { name, value });

  const arrangement = page.getByLabel('编曲区乐器筛选', { exact: true });
  const snap = page.getByLabel('网格吸附', { exact: true });
  await assertThemed(arrangement);
  const snapStyle = await assertThemed(snap);
  assert.equal(await snap.inputValue(), '16');
  await open(snap);
  const choice = snap.locator('option[value="32"]');
  await choice.hover();
  assert(await choice.evaluate(node => node.matches(':hover')));
  await choice.click();
  await waitForClosed();
  assert.equal(await snap.inputValue(), '32');
  assert(await focused(snap));
  await preference('snap', 32);
  await open(snap, true);
  await press('ArrowUp', 'Escape');
  await waitForClosed();
  assert.equal(await snap.inputValue(), '32');
  assert(await focused(snap));
  await open(snap, true);
  await press('ArrowUp', 'Enter');
  await waitForClosed();
  assert.equal(await snap.inputValue(), '16');
  assert(await focused(snap));
  await preference('snap', 16);
  report.checks.push({ surface: 'toolbar', mouse: true, keyboard: true, focus: true, style: snapStyle });
  console.log('Toolbar picker opens, commits and cancels on the app surface.');

  const settingsButton = page.getByRole('button', { name: '操作预设', exact: true });
  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  const shortcut = settings.getByLabel('快捷键基础预设', { exact: true });
  const settingsStyle = await assertThemed(shortcut);
  assert.equal(await shortcut.inputValue(), 'fl');
  await open(shortcut, true);
  await press('Tab');
  await waitForClosed();
  assert(await focused(shortcut), 'Chromium should dismiss the picker and restore focus to the select');
  await press('Tab');
  assert(await focused(settings.getByRole('textbox').first()), 'Tab from the closed picker should reach the next settings control');
  await open(shortcut, true);
  await press('ArrowDown', 'Escape');
  await waitForClosed();
  assert(await settings.isVisible(), 'Escape should close the open picker first');
  assert.equal(await shortcut.inputValue(), 'fl');
  assert(await focused(shortcut));
  await press('Escape');
  await settings.waitFor({ state: 'hidden' });
  assert(await focused(settingsButton));
  await settingsButton.click();
  await open(shortcut, true);
  await press('ArrowDown', 'Enter');
  await waitForClosed();
  assert.equal(await shortcut.inputValue(), 'logic');
  await settings.getByRole('button', { name: '应用快捷键', exact: true }).click();
  await preference('preset', 'logic');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  assert(await focused(settingsButton));
  await settingsButton.click();
  await shortcut.waitFor();
  assert.equal(await shortcut.inputValue(), 'logic');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  report.checks.push({ surface: 'settings', escape: true, tab: true, focus: true, persistence: true, style: settingsStyle });
  console.log('Settings picker closes before its dialog and persists the applied preset.');

  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1050, 720);
    window.webContents.setZoomFactor(1.5);
  });
  const splitButton = page.getByTestId('open-audio-split');
  await splitButton.click();
  const split = page.getByRole('dialog', { name: '大分轨拆分器', exact: true });
  const preset = split.getByLabel('分轨预置', { exact: true });
  const splitStyle = await assertThemed(preset);
  await open(preset);
  const vocals = preset.locator('option[value="vocals"]');
  const bounds = await vocals.evaluate(node => {
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const visible = left >= 0 && top >= 0 && right <= innerWidth + 1 && bottom <= innerHeight + 1
      && right > left && bottom > top;
    const target = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return { visible, targetable: !!target && node.contains(target) };
  });
  assert.deepEqual(bounds, { visible: true, targetable: true });
  const screenshot = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await writeFile(path.join(root, 'split-picker.png'), Buffer.from(screenshot, 'base64'));
  await vocals.click();
  await waitForClosed();
  assert.equal(await preset.inputValue(), 'vocals');
  assert.equal(await split.getByRole('group', { name: '要添加的分轨' }).locator('input:checked').count(), 1);
  assert(await focused(preset));
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await assertThemed(preset);
  await open(preset, true);
  await page.keyboard.press('Escape');
  await waitForClosed();
  assert(await split.isVisible(), 'Escape should close the splitter picker first');
  assert.equal(await preset.inputValue(), 'vocals');
  await split.getByRole('button', { name: '取消', exact: true }).click();
  await split.waitFor({ state: 'hidden' });
  report.checks.push({ surface: 'audio splitter', zoom: 1.5, forcedColors: true, bounds, style: splitStyle });
  console.log('Audio splitter picker stays clickable at 150% zoom and works in forced colors.');
  assert.deepEqual(report.rendererErrors, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error.stack;
  throw error;
} finally {
  if (app) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
    await app.close();
  }
  await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`Report: ${path.join(root, 'report.json')}`);
}
