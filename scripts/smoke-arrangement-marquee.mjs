import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { _electron as electron } from 'playwright';
import { createServer } from 'vite';

const baseline = process.argv.includes('--baseline');
const packed = process.env.NEONBS_ARRANGEMENT_TEST_BINARY;
if (baseline && packed) throw new Error('Use one baseline per test.');
const temp = path.resolve(os.tmpdir());
const server = !baseline && !packed && await createServer({ cacheDir: ".qa/vite-cache", server: { host: '127.0.0.1', port: 0 } });
if (server) await server.listen();
const errors = [], results = [];
const dimensions = page => page.evaluate(() => {
  const scroll = document.querySelector('.arrangement-scroll');
  const heads = document.querySelector('.track-header-list');
  const row = scroll.querySelector('.arrangement-lane:last-of-type') ?? [...scroll.querySelectorAll('.arrangement-lane')].at(-1);
  const head = [...heads.querySelectorAll('.track-header')].at(-1);
  const rect = scroll.getBoundingClientRect();
  return { height: scroll.scrollHeight, width: scroll.scrollWidth, clientHeight: scroll.clientHeight,
    clientWidth: scroll.clientWidth, y: scroll.scrollTop, x: scroll.scrollLeft, headY: heads.scrollTop,
    delta: row && head ? row.getBoundingClientRect().top - head.getBoundingClientRect().top : null,
    bottom: rect.top + scroll.clientHeight, right: rect.left + scroll.clientWidth, top: rect.top, left: rect.left,
    tracks: scroll.querySelectorAll('.arrangement-lane').length, hints: scroll.querySelectorAll('[data-testid=audio-drop-zone]').length,
    box: scroll.querySelector('[data-testid=region-marquee]')?.getBoundingClientRect().toJSON(),
    selected: !!scroll.querySelector('.region.selected') };
});
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const scrollTo = (page, bottom) => page.locator('.arrangement-scroll').evaluate((s, b) => { s.scrollTop = b ? s.scrollHeight : 0; s.scrollLeft = 0; }, bottom);
const resultSupplement = (results, values) => Object.assign(results.at(-1), values);
const viewportBottomViaWheel = async page => {
  await page.locator('.track-header-list').hover();
  await page.mouse.wheel(0, 9000);
  await settle(page);
  await page.waitForFunction(() => {
    const e = document.querySelector('.arrangement-scroll');
    return Math.abs(e.scrollTop - (e.scrollHeight - e.clientHeight)) < 1;
  });
};
const ppq = 960, date = new Date().toISOString();

try {
  for (const count of [0, 1, 32]) {
    const profile = await mkdtemp(path.join(temp, 'neonbs-marquee-test-'));
    let app;
    try {
      const filename = path.join(profile, 'Fixture.nbsx');
      const tracks = Array.from({ length: count }, (_, i) => ({
        id: 'track-' + i, name: 'Test track ' + i, color: '#70bba0', instrumentId: 'harp',
        volume: 1, pan: 0, muted: false, solo: false, locked: false,
      }));
      const length = count > 1 ? 120 * ppq : 4 * ppq;
      const project = { format: 'nbsx', version: 2, id: 'marquee-test', name: 'Marquee fixture', author: '', description: '',
        createdAt: date, modifiedAt: date, ppq, tracks, assets: [],
        tempos: [{ tick: 0, bpm: 120 }], timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
        instruments: [{ id: 'harp', name: 'Harp', englishName: 'Harp', block: 'Air', color: '#70bba0', nbsIndex: 0, rootMidi: 66, gmProgram: 0, sound: 'minecraft:block.note_block.harp' }],
        patterns: count ? [{ id: 'pattern', name: 'Marker', length, notes: [{ id: 'note', tick: 0, midi: 66, duration: 120, velocity: .8, pan: 0, detune: 0, height: 0 }] }] : [],
        regions: count ? [{ id: 'marker', trackId: tracks.at(-1).id, patternId: 'pattern', start: ppq, length, offset: 0, loop: false }] : [],
        audio: { profileId: 'java-1.16.5', sampleRate: 48000, masterGain: 0, directional: false, mode: 'vanilla' } };
      if (count === 32) {
        Object.assign(tracks[2], { kind:'audio', audioGroup:{sourceClipId:'fixture-original', collapsed:false} });
        Object.assign(tracks[3], { kind:'audio', parentTrackId:tracks[2].id });
        const ref = Buffer.alloc(48);
        ref.write('RIFF'); ref.writeUInt32LE(40, 4); ref.write('WAVEfmt ', 8); ref.writeUInt32LE(16, 16);
        ref.writeUInt16LE(1,20); ref.writeUInt16LE(1,22); ref.writeUInt32LE(48000,24); ref.writeUInt32LE(96000,28);
        ref.writeUInt16LE(2,32); ref.writeUInt16LE(16,34); ref.write('data',36); ref.writeUInt32LE(4,40);
        project.assets.push({ id:'fixture-guide', name:'Fixture Guide.wav', mime:'audio/wav', data:ref.toString('base64') });
        project.reference = { assetId:'fixture-guide', startTick:0, gain:.7 };
      }
      await writeFile(filename, zipSync({ mimetype: strToU8('application/vnd.exnoteblock.project+zip'), 'project.json': strToU8(JSON.stringify(project)) }));
      const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
      delete env.ELECTRON_RUN_AS_NODE; delete env.NBSX_DEV_URL;
      if (server) env.NBSX_DEV_URL = server.resolvedUrls.local[0];
      app = await electron.launch({ ...(packed ? { executablePath: packed } : {}),
        args: [...(packed ? [] : ['.']), '--mute-audio', '--user-data-dir=' + profile, filename], env });
      assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), path.resolve(profile));
      const page = await app.firstWindow();
      page.on('pageerror', error => errors.push(error.message));
      page.on('crash', () => errors.push('renderer crashed'));
      page.setDefaultTimeout(24000);
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.unmaximize(); win.setContentSize(1280, 880);
      });
      await page.locator('.arrangement-scroll').waitFor().catch(async e => {console.log(JSON.stringify({errors,url:page.url(),body:(await page.locator('body').innerText()).slice(0,800)})); throw e;});
      await settle(page);
      await scrollTo(page, true); await settle(page);
      const base = await dimensions(page);
      assert.equal(base.tracks, count, 'fixture track count');
      if (!baseline) {
        assert.equal(base.hints, count === 0 ? 1 : 0);
        if (count) assert.ok(Math.abs(base.delta) <= 1, 'last row misaligned: ' + JSON.stringify(base));
      }
      const last = page.locator('.arrangement-lane').last();
      const rect = count ? await last.boundingBox() : null;
      const x = base.left + 9;
      const y = rect ? Math.min(base.bottom - 10, rect.y + 10) : base.top + 80;
      const outside = Math.min(base.bottom + 85, 850);
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(base.right + 40, outside, { steps: 12 });
      await page.waitForTimeout(300);
      const drag = await dimensions(page).catch(async e => { console.log(JSON.stringify({count,stage:'drag',errors,base,body:(await page.locator('body').innerText()).slice(0,300)})); if(!baseline) throw e; }); if(!drag) continue;
      await page.mouse.move(base.left + 160, Math.min(base.bottom - 8, y + 32), { steps: 8 });
      const back = await dimensions(page).catch(async e => { console.log(JSON.stringify({count,stage:'return',errors,base,drag,body:(await page.locator('body').innerText()).slice(0,300)})); if(!baseline) throw e; }); if(!back) continue;
      await page.mouse.up(); await settle(page);
      const released = await dimensions(page);
      results.push({ count, base, drag, back, released });
      if (!baseline) {
        if (count) assert.ok(back.box, 'marquee lost pointer when returning');
        else assert.ok(!drag.box, 'empty project must not start a marquee');
        assert.equal(drag.height, base.height, 'marquee grew vertical scroll extent');
        assert.equal(drag.width, base.width, 'marquee grew horizontal scroll extent');
        assert.equal(released.box, undefined, 'marquee must clear on release');
        if (count) assert.ok(released.selected, 'selection must still work after moving back');
        if (count === 32) {
          await page.getByRole('button', { name: '折叠分轨组', exact: true }).click();
          assert.equal((await dimensions(page)).tracks, 31);
          await page.locator('summary[aria-label=添加轨道]').click();
          await page.getByRole('button', { name: '显示和弦轨', exact: true }).click();
          await page.getByTestId('reference-clip').waitFor();
          await settle(page);
          await viewportBottomViaWheel(page);
          const chord = await dimensions(page);
          assert.ok(Math.abs(chord.delta) <= 1, 'last row misaligned with folded group, reference and chord lanes');
          assert.equal(chord.y, chord.headY);
          resultSupplement(results, { chord });
          // Vertical auto-scroll is still useful within the actual row range.
          await scrollTo(page, false); await settle(page);
          const top = await dimensions(page);
          await page.mouse.move(top.left + 100, top.top + 95); await page.mouse.down();
          await page.mouse.move(top.left + 150, top.bottom - 2, { steps: 8 });
          await page.waitForTimeout(240);
          const auto = await dimensions(page);
          await page.keyboard.press('Escape'); await page.mouse.up(); await settle(page);
          assert.ok(auto.y > top.y, 'vertical edge autoscroll should still work');
          assert.equal(auto.height, top.height);
          assert.equal((await dimensions(page)).box, undefined, 'Escape must cancel selection overlay');
          resultSupplement(results, { autoScroll: auto.y - top.y });
        }
        if (count === 1) {
          await page.locator('.arrangement-scroll').evaluate(element => {
            const sr = 48000, n = 24000, bytes = new ArrayBuffer(44 + 2 * n), w = new DataView(bytes);
            const stamp = (at, str) => [...str].forEach((c, i) => w.setUint8(at + i, c.charCodeAt(0)));
            stamp(0, 'RIFF'); w.setUint32(4, 36 + 2*n, true); stamp(8,'WAVE'); stamp(12,'fmt ');
            w.setUint32(16,16,true); w.setUint16(20,1,true); w.setUint16(22,1,true);
            w.setUint32(24,sr,true); w.setUint32(28,2*sr,true); w.setUint16(32,2,true); w.setUint16(34,16,true);
            stamp(36,'data'); w.setUint32(40,2*n,true);
            for(let i=0;i<n;i++) w.setInt16(44+2*i, Math.round(9000*Math.sin(i*440*2*Math.PI/sr)), true);
            const transfer = new DataTransfer();
            transfer.items.add(new File([bytes], 'Synthetic Test.wav', { type:'audio/wav' }));
            const bound = element.getBoundingClientRect();
            element.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:transfer, clientX:bound.left+40 }));
          });
          const clip = page.locator('.audio-region').first();
          const optionalRuntimeMissing = page.getByText(/音频导入失败.*(?:运行环境尚未安装|尚未安装可选的本地音频组件)/);
          // Fresh isolated/package test profiles need not have the optional Python runtime.
          // The specific optional-backend response also proves that the real drop handler
          // still forwarded the WAV when the footer prompt was hidden.
          await clip.or(optionalRuntimeMissing).first().waitFor();
          if (await clip.count()) {
            assert.match(await clip.innerText(), /Synthetic Test/);
            assert.equal((await dimensions(page)).tracks, 2);
            resultSupplement(results, { wavDrop: 'decoded' });
          } else {
            assert.equal((await dimensions(page)).tracks, 1);
            resultSupplement(results, { wavDrop: 'reached backend; optional audio runtime missing' });
          }
          assert.equal((await dimensions(page)).hints, 0);
        }
      }
    } finally {
      await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy())).catch(() => {});
      await app?.close().catch(() => {});
      assert.ok(path.dirname(profile) === temp && path.basename(profile).startsWith('neonbs-marquee-test-'));
      await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    }
  }
  console.log(JSON.stringify({ errors, results }));
  assert.deepEqual(errors, []);
} finally {
  if (server) await server.close();
}

