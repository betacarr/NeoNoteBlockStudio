import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { ffmpegExecutable } from '../electron/agent-audio-encode.ts';
import { _electron as electron } from 'playwright';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { BasicInstrument, BasicPreset, BasicSample, BasicSoundBank, SpessaLog } from 'spessasynth_core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const run = promisify(execFile),
  base = path.resolve('.local/agent-smoke');
await mkdir(base, { recursive: true });
const profile = await mkdtemp(path.join(base, 'profile-'));
const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
const packaged = process.argv.includes('--packaged')
  ? path.resolve(process.argv[process.argv.indexOf('--packaged') + 1])
  : undefined;
const app = await electron.launch({
  executablePath: packaged,
  timeout: 120000,
  args: [...(packaged ? [] : ['.']), '--mute-audio', '--user-data-dir=' + profile],
  env,
});
const toolPath = (name) =>
  packaged
    ? process.platform === 'darwin'
      ? path.resolve(path.dirname(packaged), '..', 'Resources', 'agent-tools', name, 'index.mjs')
      : path.join(path.dirname(packaged), 'resources', 'agent-tools', name, 'index.mjs')
    : path.resolve('tools', name, 'dist/index.mjs');
const mcp = toolPath('neonbs-mcp'),
  cli = toolPath('neonbs-cli');
async function client() {
  const c = new Client({ name: 'neonbs-smoke', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [mcp, '--profile', profile] }));
  return c;
}
const call = async (c, name, args = {}) => {
  // The editor allows 180 s for rendering and the MCP bridge waits 185 s.
  // Leave non-render calls on the SDK's normal timeout.
  const render = name === 'neonbs_render_audio' || name === 'neonbs_render_stems';
  const start = Date.now();
  try {
    const response = await c.callTool({ name, arguments: args }, undefined, render ? { timeout: 190000 } : undefined);
    return response.structuredContent;
  } catch (error) {
    console.error(name, 'failed after', Date.now() - start, 'ms');
    throw error;
  } finally {
    if (render) console.log(name, args.engine ?? 'project', Date.now() - start, 'ms');
  }
};
const ok = async (c, name, args = {}) => {
  const r = await call(c, name, args);
  assert.ok(r?.ok, JSON.stringify(r));
  return r;
};
const clients = [];
try {
  const page = await app.firstWindow(),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Cold Rosetta translation can delay the first workspace paint.
  await page.getByRole('button', { name: '新建工程', exact: true }).click({ timeout: 60000 });
  await page.getByRole('menuitem', { name: '帮助', exact: true }).click();
  await page.getByRole('menuitem', { name: '打开示例工程 · 欢乐颂' }).click();
  const a = await client();
  clients.push(a);
  const {tools}=await a.listTools();
  const schema=tools.find(tool=>tool.name==='neonbs_note_add').inputSchema;
  assert.ok(['sessionId','baseRevision','patternId','notes'].every(key=>schema.required.includes(key)));
  assert.equal((await call(a, 'neonbs_query_summary')).code, 'AGENT_DISABLED');
  await page.getByRole('menuitem',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'命令面板…',exact:true}).click();
  const search = page.getByLabel('搜索命令');
  await search.fill('Agent');
  await search.press('Space');
  assert.equal(await search.inputValue(), 'Agent ');
  await search.fill('设置');
  await page.getByLabel('搜索命令').press('Enter');
  await page.getByRole('button', { name: 'Agent 与音源' }).click();
  await page.getByLabel('允许 Agent 控制').click();
  await page.locator('.agent-indicator').waitFor();
  await page.keyboard.press('Escape');
  let info = (await ok(a, 'neonbs_query_summary')).data;
  const ctx = () => ({ sessionId: info.sessionId, baseRevision: info.revision }),
    patternId = info.regions[0].patternId;
  const b = await client();
  clients.push(b);
  assert.equal((await ok(b, 'neonbs_query_summary')).data.id, info.id);
  const events = [];
  b.setNotificationHandler(ResourceUpdatedNotificationSchema, (event) => events.push(event.params));
  await b.subscribeResource({ uri: 'neonbs://project/summary' });
  const args = { ...ctx(), patternId, notes: [{ tick: 0, midi: 'C#4', velocity: 0.7 }] };
  assert.equal((await call(b, 'neonbs_note_add', args)).code, 'CONTROL_HELD');
  await page.getByRole('button', { name: '编辑速度与拍号', exact: true }).click();
  const timing = page.getByRole('dialog', { name: '速度与拍号' });
  await timing.waitFor();
  assert.equal((await call(a, 'neonbs_note_add', args)).code, 'BUSY_USER_GESTURE');
  await page.keyboard.press('Escape');
  await timing.waitFor({ state: 'hidden' });
  const dr = await ok(a, 'neonbs_execute', {
    ...ctx(),
    cmd: 'note.add',
    args: { patternId, notes: args.notes },
    dryRun: true,
  });
  assert.equal(dr.revision, info.revision);
  assert.equal(dr.diffSummary.created, 1);
  const ruler = await page.locator('.arrangement-ruler').boundingBox();
  await page.mouse.move(ruler.x + 15, ruler.y + 18);
  await page.mouse.down();
  assert.equal((await call(a, 'neonbs_note_add', args)).code, 'BUSY_USER_GESTURE');
  await page.mouse.up();
  const added = await ok(a, 'neonbs_note_add', args);
  assert.equal(added.revision, info.revision + 1);
  await page.waitForFunction((n) => +document.querySelector('.studio').dataset.revision === n, added.revision);
  assert.equal((await call(a, 'neonbs_note_add', args)).code, 'REVISION_CONFLICT');
  info.revision = added.revision;
  await page.waitForFunction(() => document.title.startsWith('●'));
  assert.ok(events.some((event) => event._meta?.revision === added.revision && event._meta.origin === 'agent'));
  const region = info.regions[0];
  await ok(a, 'neonbs_view_reveal', {
    ...ctx(),
    trackId: region.trackId,
    regionId: region.id,
    noteIds: added.results[0].created,
    focus: 'piano',
  });
  assert.deepEqual((await ok(b, 'neonbs_query_selection')).data.noteIds, added.results[0].created);
  const recovery = path.join(profile, 'recovery.nbsx'),
    deadline = Date.now() + 45000;
  while (
    !(await readFile(recovery)
      .then((b) => b.length > 0)
      .catch(() => false))
  ) {
    assert.ok(Date.now() < deadline, 'Agent edit did not autosave');
    await delay(500);
  }
  assert.equal(await page.evaluate(async () => (await window.desktop.recover()).projectId), info.id);
  assert.equal((await ok(a, 'neonbs_history_list')).data.undo.at(-1).label, 'Agent: 按片段源内位置添加音符');
  info.revision = (await ok(a, 'neonbs_history_undo', ctx())).revision;
  const argsRender = { ...ctx(), range: { start: '1:1:0', end: '5:1:0' }, sampleRate: 22050 };
  const mc = (await ok(a, 'neonbs_render_audio', { ...argsRender, engine: 'minecraft', name: 'minecraft.wav' })).results[0];
  assert.ok(mc.peak > 0 && Number.isFinite(mc.lufs));
  assert.ok(Math.abs(mc.duration - (16 * 60) / info.tempos[0].bpm) < 1 / 22050);
  const bytes = await readFile(mc.path),
    resource = await a.readResource({ uri: mc.uri });
  assert.deepEqual(Buffer.from(resource.contents[0].blob, 'base64'), bytes);
  const range = { start: 0, end: info.ppq };
  const trackId = info.tracks[0].id;
  const analysis = (await ok(b, 'neonbs_analysis_report', { tracks: [trackId], range })).data;
  assert.equal(analysis.trackPeaks[0].trackId, trackId);
  assert.ok(analysis.trackPeaks[0].peak > 0);
  const png = (await ok(a, 'neonbs_render_pianoRollImage', { ...ctx(), trackId, range })).results[0];
  assert.equal((await readFile(png.path)).readUInt32BE(0), 0x89504e47);
  assert.equal((await a.readResource({ uri: png.uri })).contents[0].mimeType, 'image/png');
  const codecs = process.argv.includes('--codecs');
  if (codecs) {
    for (const [format, mime] of [
      ['ogg', 'audio/ogg'],
      ['mp3', 'audio/mpeg'],
    ]) {
      const r = (await ok(a, 'neonbs_render_audio', { ...ctx(), range, format, name: 'test.' + format })).results[0];
      const result = (await a.readResource({ uri: r.uri })).contents[0];
      assert.equal(result.mimeType, mime);
      const encoded = await readFile(r.path);
      assert.deepEqual(Buffer.from(result.blob, 'base64'), encoded);
      if (format === 'ogg') assertVorbis(encoded, 2);
      await run(ffmpegExecutable(), ['-nostdin', '-v', 'error', '-xerror', '-i', r.path, '-f', 'null', '-']);
    }
  }
  const sampleHash = (data) => createHash('sha256').update(data).digest('hex');
  const banks = await page.evaluate(async () => {
    if (window.desktop.platform === 'win32') await window.desktop.agent.addBank('system');
    else await window.desktop.agent.addBank('default');
    return window.desktop.agent.banks();
  });
  assert.ok((await ok(a, 'neonbs_query_presets', { soundfontId: banks[0].id })).data.total >= 128);
  info.revision = (await ok(a, 'neonbs_project_setPreviewBackend', { ...ctx(), backend: 'soundfont' })).revision;
  const gm = (await ok(a, 'neonbs_render_audio', { ...argsRender, ...ctx(), engine: 'soundfont', name: 'gm.wav' }))
    .results[0];
  assert.ok(gm.peak > 0 && Number.isFinite(gm.lufs));
  assert.notEqual(sampleHash(await readFile(gm.path)), sampleHash(bytes));
  if (process.argv.includes('--default-bank')) {
    const downloaded = await page.evaluate(() => window.desktop.agent.addBank('default'));
    assert.equal(downloaded.sha256, '9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe');
    assert.ok((await ok(a, 'neonbs_query_presets', { soundfontId: downloaded.id })).data.total >= 128);
    const segment = (await ok(a, 'neonbs_render_audio', { ...ctx(), range, engine: 'soundfont', name: 'generaluser' }))
      .results[0];
    assert.ok(segment.peak > 0);
  }
  if (codecs) {
    SpessaLog.setLogLevel(false, false, false);
    const rate = 22050,
      length = rate / 2,
      tone = Float32Array.from({ length }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / rate));
    const bank = new BasicSoundBank('sf2'),
      ins = new BasicInstrument(),
      preset = new BasicPreset(bank);
    const sample = new BasicSample('Test sine', rate, 69, 0, 1, 0, length);
    sample.setAudioData(tone, rate);
    ins.name = 'Test sine';
    preset.name = 'Test sine';
    ins.createZone(sample);
    preset.createZone(ins);
    bank.addSamples(sample);
    bank.addInstruments(ins);
    bank.addPresets(preset);
    for (const format of ['sf2', 'sf3']) {
      if (format === 'sf3') {
        const encoded = await monoVorbisFixture(profile);
        assertVorbis(encoded, 1);
        sample.setCompressedData(encoded);
      }
      const file = path.join(profile, 'tone.' + format),
        sf = Buffer.from(bank.writeSF2());
      await writeFile(file, sf);
      assert.equal(sf.includes(Buffer.from('OggS')), format === 'sf3');
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, file);
      const local = await page.evaluate(() => window.desktop.agent.addBank('file'));
      info.revision = (
        await ok(a, 'neonbs_track_setMonitor', {
          ...ctx(),
          trackId,
          backend: 'soundfont',
          soundfontId: local.id,
          program: 0,
        })
      ).revision;
      const output = (await ok(a, 'neonbs_render_audio', { ...ctx(), range, tracks: [trackId], name: 'tone-' + format }))
        .results[0];
      assert.ok(output.peak > 0);
    }
    info.revision = (
      await ok(a, 'neonbs_track_setMonitor', { ...ctx(), trackId, backend: 'soundfont', soundfontId: banks[0].id })
    ).revision;
  }
  const stems = (
    await ok(a, 'neonbs_render_stems', {
      ...ctx(),
      tracks: info.tracks.slice(0, 2).map((t) => t.id),
      range: { start: 0, end: info.ppq },
      engine: 'minecraft',
    })
  ).results[0].stems;
  assert.equal(stems.length, 2);
  assert.equal((await call(a, 'neonbs_export_midi', { ...ctx(), name: '../bad.mid' })).ok, false);
  const output = (await ok(a, 'neonbs_project_saveAs', { ...ctx(), name: 'review.nbsx' })).results[0].path;
  assert.equal(path.dirname(output), path.join(profile, 'agent-out'));
  await ok(a, 'neonbs_project_save', ctx());
  for (const [tool, name] of [
    ['neonbs_export_nbs', 'review.nbs'],
    ['neonbs_export_midi', 'review.mid'],
  ])
    assert.ok((await readFile((await ok(a, tool, { ...ctx(), name })).results[0].path)).length);
  const script = path.join(profile, 'edit.json'),
    out = path.join(profile, 'edited.nbsx');
  await writeFile(script, JSON.stringify({ commands: [{ cmd: 'project.setMeta', args: { name: 'CLI roundtrip' } }] }));
  await run(process.execPath, [cli, 'open', output, '--exec', script, '--out', out]);
  const offline = JSON.parse((await run(process.execPath, [cli, 'open', out])).stdout);
  assert.equal(offline.name, 'CLI roundtrip');
  assert.equal(offline.audio.previewBackend, 'soundfont');
  await ok(a, 'neonbs_transport_play', ctx());
  await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
  await ok(a, 'neonbs_transport_stop', ctx());
  await a.close();
  await b.close();
  clients.length = 0;
  if (process.argv.includes('--inspector')) {
    const inspector = async (method, rest = []) => {
      const { stdout } = await run(
        process.execPath,
        [
          process.env.npm_execpath,
          'exec',
          '--yes',
          '--package=@modelcontextprotocol/inspector',
          '--',
          'mcp-inspector',
          '--cli',
          process.execPath,
          mcp,
          '--profile',
          profile,
          '--method',
          method,
          ...rest,
        ],
        { timeout: 120000, maxBuffer: 8 * 1024 ** 2, windowsHide: true },
      );
      return JSON.parse(stdout.slice(stdout.indexOf('{')));
    };
    const inspectCall = async (name, fields = {}) => {
      const r = await inspector('tools/call', [
        '--tool-name',
        name,
        ...Object.entries(fields).flatMap(([k, v]) => ['--tool-arg', k + '=' + String(v)]),
      ]);
      return r.structuredContent ?? JSON.parse(r.content[0].text);
    };
    const current = (await inspectCall('neonbs_query_summary')).data;
    const changed = await inspectCall('neonbs_project_setMeta', {
      sessionId: current.sessionId,
      baseRevision: current.revision,
      name: 'Inspector edit',
    });
    assert.ok(changed.ok, JSON.stringify(changed));
    const undo = await inspectCall('neonbs_history_undo', { sessionId: current.sessionId, baseRevision: changed.revision });
    assert.ok(undo.ok);
  }
  const last = await client();
  clients.push(last);
  const current = (await ok(last, 'neonbs_query_summary')).data;
  await page.getByRole('button', { name: '收回控制权', exact: true }).click();
  assert.equal(
    (
      await call(last, 'neonbs_project_setMeta', {
        sessionId: current.sessionId,
        baseRevision: current.revision,
        name: 'reclaimed',
      })
    ).code,
    'CONTROL_HELD',
  );
  await page.getByRole('button', { name: '断开', exact: true }).click();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      profile,
      packaged: !!packaged,
      defaultBank: process.argv.includes('--default-bank'),
      codecs,
      autosave: true, tools:tools.length,
      events: events.length,
      offline: offline.name,
      inspector: process.argv.includes('--inspector'),
      minecraft: { duration: mc.duration, peak: mc.peak, lufs: mc.lufs },
      soundfont: { duration: gm.duration, peak: gm.peak, lufs: gm.lufs },
      stems: stems.length,
    }),
  );
} catch (error) {
  console.error(error);
  throw error;
} finally {
  for (const c of clients) await c.close().catch(() => {});
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy())).catch(() => {});
  await app.close().catch(() => {});
}

function assertVorbis(data, channels) {
  assert.equal(data.toString('ascii', 0, 4), 'OggS');
  const header = data.indexOf(Buffer.from('\x01vorbis'));
  assert.ok(header >= 0, 'Expected an Ogg Vorbis identification packet');
  assert.equal(data[header + 11], channels);
}

async function monoVorbisFixture(directory) {
  const ffmpeg = ffmpegExecutable();
  const input = ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=22050:duration=0.5'];
  try {
    return (await run(ffmpeg, [...input, '-c:a', 'libvorbis', '-f', 'ogg', 'pipe:1'], { encoding: 'buffer' })).stdout;
  } catch (error) {
    if (!/Unknown encoder ['"]libvorbis['"]/.test(String(error.stderr))) throw error;
    // SF3 needs a mono sample. FFmpeg's native Vorbis encoder is stereo-only.
    const wav = path.join(directory, 'tone.wav'), ogg = path.join(directory, 'tone.ogg');
    await run(ffmpeg, [...input, wav]);
    await run('sndfile-convert', [wav, ogg]);
    return readFile(ogg);
  }
}
