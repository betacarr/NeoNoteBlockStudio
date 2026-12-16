import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { _electron as electron } from 'playwright';

const temp = path.resolve(os.tmpdir());
const profile = await mkdtemp(path.join(temp, 'neonbs-arrangement-scroll-'));
const filename = path.join(profile, 'Arrangement scroll test.nbsx');
const ppq = 960;
const length = ppq * 480;
const timestamp = new Date().toISOString();
const tracks = Array.from({ length: 32 }, (_, i) => ({
  id: `track-${i + 1}`, name: `Test track ${i + 1}`, color: '#70bba0', instrumentId: 'harp',
  volume: 1, pan: 0, muted: false, solo: false, locked: false,
}));
const project = {
  format: 'nbsx', version: 2, id: 'scroll-test', name: 'Arrangement scroll test', author: '', description: '',
  createdAt: timestamp, modifiedAt: timestamp, ppq,
  tempos: [{ tick: 0, bpm: 120 }], timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks, assets: [],
  instruments: [{ id: 'harp', name: 'Harp', englishName: 'Harp', block: 'Air', color: '#70bba0',
    nbsIndex: 0, rootMidi: 66, gmProgram: 0, sound: 'minecraft:block.note_block.harp' }],
  patterns: [{ id: 'marker-pattern', name: 'Same-pitch markers', length,
    notes: Array.from({ length: 480 }, (_, i) => ({ id: `marker-${i}`, tick: i * ppq,
      midi: 66, duration: ppq / 4, velocity: 0.8, pan: 0, detune: 0, height: 0 })) }],
  regions: [{ id: 'long-clip', trackId: tracks[0].id, patternId: 'marker-pattern', start: 0, length, offset: 0, loop: false }],
  audio: { profileId: 'java-1.16.5', sampleRate: 48000, masterGain: 0, directional: false, mode: 'vanilla' },
};

const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
const result = { buttons: [], mixerButtons: [], horizontal: null, errors: [] };
let app;
try {
  await writeFile(filename, zipSync({
    mimetype: strToU8('application/vnd.exnoteblock.project+zip'),
    'project.json': strToU8(JSON.stringify(project)),
  }));
  app = await electron.launch({ args: ['.', '--mute-audio', '--user-data-dir=' + profile, filename], env });
  assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), path.resolve(profile));
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => result.errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.unmaximize();
    window.setContentSize(1280, 880);
  });
  const viewport = page.locator('.arrangement-scroll');
  const headers = page.locator('.track-header-list');
  const firstTrack = headers.getByRole('button', { name: '选择轨道 Test track 1', exact: true });
  const target = headers.locator('[data-track-id="track-13"]');
  await firstTrack.click();
  assert.equal(await firstTrack.getAttribute('aria-pressed'), 'true');
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  const clip = viewport.locator('[data-region-id="long-clip"]');
  await clip.locator('.region-notes').first().waitFor();
  await viewport.hover();
  const monitor = await page.evaluateHandle(() => {
    const view = document.querySelector('.arrangement-scroll');
    const region = view.querySelector('[data-region-id="long-clip"]');
    const frames = [];
    let frame;
    function read() {
      const v = view.getBoundingClientRect();
      const r = region.getBoundingClientRect();
      const left = Math.max(v.left + view.clientLeft, r.left + region.clientLeft);
      const right = Math.min(v.left + view.clientLeft + view.clientWidth, r.left + region.clientLeft + region.clientWidth);
      const ranges = [...region.querySelectorAll('.region-notes')]
        .filter(canvas => canvas.width && canvas.height)
        .map(canvas => canvas.getBoundingClientRect())
        .filter(canvas => canvas.left < right && canvas.right > left)
        .sort((a, b) => a.left - b.left);
      let coveredTo = left, gap = 0;
      for (const range of ranges) {
        gap = Math.max(gap, range.left - coveredTo);
        coveredTo = Math.max(coveredTo, range.right);
      }
      return { scrollLeft: view.scrollLeft, gap: Math.max(gap, right - coveredTo) };
    }
    function capture() {
      frames.push(read());
      frame = requestAnimationFrame(capture);
    }
    capture();
    return { take() { return frames.splice(0); }, stop() { cancelAnimationFrame(frame); return frames; } };
  });
  // Drag the native horizontal thumb, including a reversal before releasing it.
  const thumb = await viewport.evaluate(view => {
    const rect = view.getBoundingClientRect();
    return { x: rect.left + view.clientLeft + view.clientWidth ** 2 / view.scrollWidth / 2,
      y: rect.top + view.clientTop + view.clientHeight + (view.offsetHeight - view.clientHeight - 2 * view.clientTop) / 2 };
  });
  await page.mouse.move(thumb.x, thumb.y);
  await page.mouse.down();
  await page.mouse.move(thumb.x + 300, thumb.y, { steps: 20 });
  await page.mouse.move(thumb.x, thumb.y, { steps: 20 });
  await page.mouse.up();
  await settle();
  const drag = await monitor.evaluate(monitor => monitor.take());
  const farthest = Math.max(...drag.map(frame => frame.scrollLeft));
  result.drag = { frames: drag.length, travel: farthest, end: drag.at(-1).scrollLeft,
    gapFrames: drag.filter(frame => frame.gap > 2).length, maxGap: Math.max(...drag.map(frame => frame.gap)) };
  await viewport.hover();
  for (const delta of [220, 260, 310, 280, -210, -280, -230, 280, 220]) {
    await page.mouse.wheel(delta, 0);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await settle();
  const frames = await monitor.evaluate(monitor => monitor.stop());
  await monitor.dispose();
  const positions = frames.map(frame => frame.scrollLeft);
  const positive = positions.some((position, i) => i > 0 && position > positions[i - 1]);
  const negative = positions.some((position, i) => i > 0 && position < positions[i - 1]);
  const gaps = frames.filter(frame => frame.gap > 2);
  const ink = await clip.evaluate((region, beats) => {
    const view = region.closest('.arrangement-scroll');
    const viewportLeft = view.getBoundingClientRect().left + view.clientLeft;
    const regionRect = region.getBoundingClientRect();
    const origin = regionRect.left + region.clientLeft;
    const beatWidth = regionRect.width / beats;
    const canvases = [...region.querySelectorAll('.region-notes')].map(canvas => ({ canvas, rect: canvas.getBoundingClientRect() }));
    let checked = 0, painted = 0;
    for (let beat = 0; beat < beats; beat++) {
      const sample = origin + (beat + 0.125) * beatWidth;
      if (sample < viewportLeft + 3 || sample > viewportLeft + view.clientWidth - 3) continue;
      checked++;
      if (canvases.some(({ canvas, rect }) => {
        if (!canvas.width || !canvas.height || sample < rect.left || sample >= rect.right) return false;
        const column = Math.floor((sample - rect.left) * canvas.width / rect.width);
        const values = canvas.getContext('2d').getImageData(column, 0, 1, canvas.height).data;
        return values.some((value, i) => i % 4 === 3 && value > 0);
      })) painted++;
    }
    return { checked, painted };
  }, length / ppq);
  result.horizontal = { frames: frames.length, travel: Math.max(...positions) - Math.min(...positions),
    positive, negative, gapFrames: gaps.length, maxGap: Math.max(0, ...gaps.map(frame => frame.gap)), ink };

  const scrollState = () => page.evaluate(() => {
    const view = document.querySelector('.arrangement-scroll');
    const headers = document.querySelector('.track-header-list');
    const mixer = document.querySelector('.mixer-scroll');
    return { top: view.scrollTop, headerTop: headers.scrollTop, left: view.scrollLeft,
      workspaceTop: document.querySelector('.center-workspace').scrollTop,
      selected: headers.querySelector('.track-header.active')?.getAttribute('data-track-id'),
      ...(mixer && { mixerTop: mixer.scrollTop, mixerLeft: mixer.scrollLeft,
        mixerSelected: mixer.querySelector('.mixer-strip.active')?.getAttribute('data-track-id') }) };
  });
  const toggleSequence = [['M', true], ['M', false], ['S', true], ['S', false]];
  const arrangeScrollDown = async () => {
    let state = await scrollState();
    if (state.top < 500) {
      await viewport.hover();
      await page.mouse.wheel(0, 555 - state.top);
      await page.waitForFunction(() => {
        const view = document.querySelector('.arrangement-scroll');
        const headers = document.querySelector('.track-header-list');
        return view.scrollTop >= 500 && view.scrollTop === headers.scrollTop;
      });
      await settle();
      state = await scrollState();
    }
    return state;
  };
  const clickVisibleButton = async button => {
    // Use the pointer directly so Playwright does not scroll the target into view.
    const { x, y } = await button.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      if (document.elementFromPoint(x, y) !== element) throw new Error('Test button is clipped');
      return { x, y };
    });
    await page.mouse.click(x, y);
    await settle();
  };
  for (const [label, pressed] of toggleSequence) {
    const button = target.getByRole('button', { name: label, exact: true });
    const state = await arrangeScrollDown();
    await clickVisibleButton(button);
    result.buttons.push({ label, expected: pressed, pressed: await button.getAttribute('aria-pressed') === 'true',
      before: state, after: await scrollState() });
  }

  await page.locator('.status-bar').getByRole('button', { name: '混音器', exact: true }).click();
  const mixer = page.locator('.mixer-scroll');
  const mixerTrack = mixer.locator('.mixer-strip[data-track-id="track-13"]');
  await mixer.waitFor();
  await settle();
  if ((await scrollState()).top < 500) await arrangeScrollDown();
  const distance = await mixerTrack.evaluate(strip => {
    const view = strip.closest('.mixer-scroll');
    const track = strip.getBoundingClientRect(), viewport = view.getBoundingClientRect();
    return Math.round((track.left + track.right - viewport.left - viewport.right) / 2);
  });
  assert.ok(distance > 200, 'The mixer target must start outside the centered viewport');
  await mixer.hover();
  await page.mouse.wheel(distance, 0);
  await page.waitForFunction(() => document.querySelector('.mixer-scroll').scrollLeft > 200);
  await settle();
  for (const [label, pressed] of toggleSequence) {
    const button = mixerTrack.getByRole('button', { name: `Test track 13 ${label === 'M' ? '静音' : '独奏'}`, exact: true });
    const before = await scrollState();
    await clickVisibleButton(button);
    result.mixerButtons.push({ label, expected: pressed, pressed: await button.getAttribute('aria-pressed') === 'true',
      headerPressed: await target.getByRole('button', { name: label, exact: true }).getAttribute('aria-pressed') === 'true',
      before, after: await scrollState() });
  }

  console.log(JSON.stringify(result));
  const failures = [];
  if (result.errors.length) failures.push('Renderer errors');
  if (farthest < 2000 || result.drag.end > farthest / 2) failures.push('Scrollbar drag did not travel out and back');
  if (result.drag.gapFrames) failures.push('Scrollbar drag exposed a gap in the clip preview');
  if (!positive || !negative || result.horizontal.travel < 400) failures.push('Horizontal scrolling did not travel both ways');
  if (gaps.length) failures.push('The notes canvas left a gap in the clip viewport');
  if (ink.checked < 8 || ink.painted !== ink.checked) failures.push('Visible marker ink is missing');
  for (const button of result.buttons) {
    if (button.pressed !== button.expected) failures.push(`${button.label} did not toggle to ${button.expected}`);
    if (JSON.stringify(button.before) !== JSON.stringify(button.after)) {
      failures.push(`${button.label} changed the viewport or selected track when toggled to ${button.expected}`);
    }
  }
  for (const button of result.mixerButtons) {
    if (button.pressed !== button.expected || button.headerPressed !== button.expected) {
      failures.push(`Mixer ${button.label} did not toggle to ${button.expected} in both panels`);
    }
    if (button.before.selected !== 'track-1' || button.before.mixerSelected !== 'track-1'
      || button.before.top < 500 || button.before.mixerLeft < 200
      || JSON.stringify(button.before) !== JSON.stringify(button.after)) {
      failures.push(`Mixer ${button.label} changed the workspace or selected track when toggled to ${button.expected}`);
    }
  }
  assert.deepEqual(failures, []);
} finally {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
  await app?.close().catch(() => {});
  assert.ok(path.dirname(path.resolve(profile)) === temp && path.basename(profile).startsWith('neonbs-arrangement-scroll-'));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
