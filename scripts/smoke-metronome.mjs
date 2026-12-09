import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { _electron as electron } from 'playwright';
import { checkMetronomePulses } from './check-metronome-pulses.mjs';

const args = process.argv.slice(2);
assert(args.length === 0 || (args.length === 2 && args[0] === '--packaged' && !args[1].startsWith('--')),
  'Usage: node scripts/smoke-metronome.mjs [--packaged <app executable>]');
const executablePath = args.length ? path.resolve(args[1]) : undefined;

const base = path.resolve('.local/metronome-smoke');
await mkdir(base, { recursive: true });
const root = await mkdtemp(path.join(base, 'run-'));
const profile = path.join(root, 'profile');
process.env.npm_config_cache = path.join(base, 'npm-cache');
if (process.platform === 'win32') {
  const temporary = path.join(root, 'tmp');
  await mkdir(temporary);
  Object.assign(process.env, { TEMP: temporary, TMP: temporary });
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;

const helper = path.join(root, 'fixture.mjs');
await build({
  stdin: {
    contents: `export { createProject, newNote } from './src/core/project.ts';
      export { saveNbsx } from './src/core/container.ts';`,
    resolveDir: process.cwd(),
    sourcefile: 'metronome-fixture.ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: helper,
});
const { createProject, newNote, saveNbsx } = await import(pathToFileURL(helper).href);
const fixture = createProject('节拍器回归测试');
fixture.tempos[0].bpm = 137;
fixture.patterns[0].notes = [newNote(0, 60, 240)];

// The single-note fixture embeds a quarter-second of silent mono PCM so the
// live sample path runs with an identifiable buffer on any installation.
const rate = 48_000, frames = rate / 4, wav = Buffer.alloc(44 + frames * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
wav.writeUInt32LE(frames * 2, 40);
fixture.assets.push({ id: 'silent-test-sample', name: 'silent-test-sample.wav', mime: 'audio/wav', data: wav.toString('base64') });
fixture.instruments.find(instrument => instrument.id === 'harp').assetId = 'silent-test-sample';
const source = path.join(root, 'metronome.nbsx');
await writeFile(source, saveNbsx(fixture));

const shortLoop = createProject('节拍器 50 ms 短循环');
shortLoop.tempos[0].bpm = 120;
shortLoop.cycle = { start: 0, end: 96, enabled: true };
const shortLoopSource = path.join(root, 'metronome-short-loop.nbsx');
await writeFile(shortLoopSource, saveNbsx(shortLoop));

async function installProbe(page, oscillatorNumber, delayMs, capturePulses = false) {
  await page.evaluate(({ oscillatorNumber, delayMs, capturePulses }) => {
    const audio = AudioContext.prototype;
    const oscillators = OscillatorNode.prototype;
    const buffers = AudioBufferSourceNode.prototype;
    const create = audio.createOscillator;
    const startOscillator = oscillators.start;
    const startBuffer = buffers.start;
    const methods = [[audio, 'createOscillator'], [oscillators, 'start'], [buffers, 'start']]
      .map(([prototype, key]) => ({ prototype, key, descriptor: Object.getOwnPropertyDescriptor(prototype, key) }));
    const clicks = [];
    const automation = new WeakMap();
    let created = 0, injectedMs, delayedOscillator, firstBuffer, liveVoices = 0, peakVoices = 0;

    function elapsedClicks() {
      return clicks.filter(({ context, when, stopAt }) => when < stopAt && context.currentTime >= when);
    }

    function observeParameter(parameter) {
      const events = [], setValue = parameter.setValueAtTime;
      const cancel = parameter.cancelScheduledValues;
      parameter.setValueAtTime = function (value, when) {
        const result = setValue.call(this, value, when);
        events.push({ value, when });
        return result;
      };
      parameter.cancelScheduledValues = function (when) {
        const result = cancel.call(this, when);
        for (let index = events.length - 1; index >= 0; index--) {
          if (events[index].when >= when) events.splice(index, 1);
        }
        return result;
      };
      return events;
    }

    function elapsedPulses() {
      return elapsedClicks().flatMap(({ context, when: startedAt, now, stopAt, envelope }) => {
        const elapsedThrough = context.currentTime;
        return envelope.gain.filter(({ value, when }) => value > 0 && startedAt <= when && when < stopAt && when <= elapsedThrough)
          .map(({ value: gain, when }) => ({ gain, when, now,
            hz: envelope.frequency.findLast(event => event.when <= when)?.value ?? envelope.initialHz }));
      }).sort((a, b) => a.when - b.when);
    }

    audio.createOscillator = function () {
      const shouldDelay = ++created === oscillatorNumber;
      if (shouldDelay) {
        const start = performance.now();
        while (performance.now() - start < delayMs) { /* work on the renderer thread */ }
        injectedMs = performance.now() - start;
      }
      const voice = create.apply(this, arguments);
      if (shouldDelay) delayedOscillator = voice;
      if (capturePulses) {
        const frequency = observeParameter(voice.frequency), connect = voice.connect;
        voice.connect = function (destination) {
          const result = connect.apply(this, arguments);
          if (destination instanceof GainNode) {
            automation.set(this, { initialHz: this.frequency.value, frequency, gain: observeParameter(destination.gain) });
          }
          return result;
        };
      }
      return voice;
    };
    oscillators.start = function (when) {
      const now = this.context.currentTime;
      const result = startOscillator.apply(this, arguments);
      const hz = this.frequency.value;
      if (capturePulses || hz === 1500 || hz === 1000) {
        const click = { when, now, hz, delayed: this === delayedOscillator, context: this.context,
          stopAt: Infinity, envelope: automation.get(this) };
        clicks.push(click);
        if (capturePulses) {
          peakVoices = Math.max(peakVoices, ++liveVoices);
          this.addEventListener('ended', () => { liveVoices--; }, { once: true });
        }
        const stop = this.stop;
        this.stop = function (at = 0) {
          const result = stop.call(this, at);
          click.stopAt = Math.max(at, this.context.currentTime);
          return result;
        };
      }
      return result;
    };
    buffers.start = function (when) {
      const now = this.context.currentTime;
      const result = startBuffer.apply(this, arguments);
      if (!firstBuffer && this.context instanceof AudioContext) {
        firstBuffer = { when, now, context: this.context, duration: this.buffer?.duration };
      }
      return result;
    };
    window.__metronomeSmoke = {
      elapsedCount: () => elapsedClicks().length,
      elapsedPulseCount: () => elapsedPulses().length,
      pendingVoices: () => clicks.filter(({ context, stopAt }) => stopAt > context.currentTime).length,
      ready: () => injectedMs !== undefined && !!firstBuffer && elapsedClicks().length >= 2,
      read: () => {
        const elapsed = elapsedClicks();
        const { context, ...buffer } = firstBuffer;
        return { injectedMs, buffer, sameAudioClock: elapsed[0].context === context,
          clicks: elapsed.map(({ when, now, hz, delayed }) => ({ when, now, hz, delayed })) };
      },
      readPulses: () => ({ injectedMs, peakVoices, firstWhen: clicks[0].when, firstNow: clicks[0].now,
        delayedWhen: clicks.find(({ delayed }) => delayed)?.when, pulses: elapsedPulses() }),
      restore: () => {
        for (const { prototype, key, descriptor } of methods) {
          if (descriptor) Object.defineProperty(prototype, key, descriptor);
          else delete prototype[key];
        }
        delete window.__metronomeSmoke;
      },
    };
  }, { oscillatorNumber, delayMs, capturePulses });
}

async function stallRenderer(page, countMethod) {
  return page.evaluate(method => {
    const probe = window.__metronomeSmoke;
    const before = probe[method](), start = performance.now();
    while (performance.now() - start < 5500) { /* prevent renderer timers from refilling clicks */ }
    return { before, after: probe[method](), durationMs: performance.now() - start };
  }, countMethod);
}

// Check recorded times outside the renderer. A first submission must retain
// positive lead; later submissions can meet the deadline exactly.
function checkDeadlines(scenario, submissions, requireFirstLead = true) {
  for (const [index, { when, now }] of submissions.entries()) {
    const requireLead = requireFirstLead && index === 0;
    if (requireLead ? now < when : now <= when) continue;
    report.deadlineFailures.push({ scenario, beat: index + 1, when, now, lateMs: (now - when) * 1000 });
  }
}

const report = { status: 'running', packaged: !!executablePath, platform: process.platform, root,
  deadlineFailures: [], rendererErrors: [] };
let desktop;
try {
  desktop = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : ['.']), source, '--mute-audio', `--user-data-dir=${profile}`],
    env, timeout: 120_000,
  });
  const page = await desktop.firstWindow({ timeout: 60_000 });
  page.on('pageerror', error => report.rendererErrors.push(error.message));
  page.setDefaultTimeout(30_000);
  await page.locator('.piano-viewport canvas').waitFor();
  await page.waitForFunction(name => document.title.includes(name), fixture.name);
  const runtime = await desktop.evaluate(({ app }) =>
    ({ packaged: app.isPackaged, profile: app.getPath('userData'), arch: process.arch }));
  assert.equal(runtime.packaged, report.packaged);
  assert.equal(path.resolve(runtime.profile), profile);
  report.arch = runtime.arch;

  const button = name => page.getByRole('button', { name, exact: true });
  const loop = button('循环播放工程');
  const metronome = button('节拍器');
  await loop.click();
  await metronome.click();
  assert.equal(await loop.getAttribute('aria-pressed'), 'true');
  assert.equal(await metronome.getAttribute('aria-pressed'), 'true');

  await installProbe(page, 2, 100);
  await button('播放').click();
  await page.waitForFunction(() => window.__metronomeSmoke.ready());
  const first = report.firstSample = await page.evaluate(() => window.__metronomeSmoke.read());
  const downbeat = first.clicks[0];
  assert(first.injectedMs >= 100 && first.clicks[1].delayed, 'The second click oscillator must incur the injected 100 ms delay');
  assert.equal(downbeat.hz, 1500, 'The first click must be accented');
  assert(first.sameAudioClock, 'The first sample and downbeat must share the AudioContext');
  assert.equal(first.buffer.duration, frames / rate, 'The first buffer must be the embedded test sample');
  first.skewMs = (first.buffer.when - downbeat.when) * 1000;
  assert.equal(first.buffer.when, downbeat.when, `The first sample and downbeat differ by ${first.skewMs} ms`);
  checkDeadlines('first sample', [first.buffer]);
  checkDeadlines('first downbeat', [downbeat]);
  assert(first.buffer.now < first.buffer.when && downbeat.now < downbeat.when,
    'Submit both starts before their shared Web Audio deadline');
  await button('停止并回到起点').click();
  await page.evaluate(() => window.__metronomeSmoke.restore());
  console.log('100 ms second-oscillator delay preserves identical first-sample and downbeat start times');

  await installProbe(page, 1, 200);
  await button('播放').click();
  await button('暂停').waitFor();
  await page.waitForFunction(() => window.__metronomeSmoke.elapsedCount() > 0);
  const stall = await stallRenderer(page, 'elapsedCount');
  report.stall = stall;
  await page.waitForFunction(() => window.__metronomeSmoke.elapsedCount() >= 18);
  const continuity = await page.evaluate(() => window.__metronomeSmoke.read());
  const clicks = continuity.clicks.slice(0, 18);
  Object.assign(stall, { firstOscillatorDelayMs: continuity.injectedMs, clicks });
  checkDeadlines('18 consecutive beats', clicks);
  const secondsPerBeat = 60 / fixture.tempos[0].bpm;
  assert(stall.firstOscillatorDelayMs >= 200 && clicks[0].delayed, 'The first click oscillator must incur the injected 200 ms delay');
  assert(stall.durationMs >= 5500, 'The renderer stall must last at least 5.5 seconds');
  assert(stall.after - stall.before >= 11, 'Queued beats must elapse while renderer timers are blocked');
  assert(stall.before < 18, 'The checked sequence must span the renderer stall');
  for (const [index, click] of clicks.entries()) {
    assert.equal(click.hz, index % 4 === 0 ? 1500 : 1000, `Unexpected accent at beat ${index + 1}`);
    assert(Math.abs(click.when - clicks[0].when - index * secondsPerBeat) < .005, `Off-grid click at beat ${index + 1}`);
  }
  await metronome.click();
  assert.equal(await metronome.getAttribute('aria-pressed'), 'false');
  await button('停止并回到起点').click();
  await page.evaluate(() => window.__metronomeSmoke.restore());
  console.log('200 ms first-oscillator delay and 5.5 s renderer stall preserve 18 consecutive 4/4 beats');

  const oldKey = await page.locator('.studio').getAttribute('data-document-key');
  await desktop.evaluate(({ BrowserWindow, dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    BrowserWindow.getAllWindows()[0].webContents.send('menu', 'open');
  }, shortLoopSource);
  await page.waitForFunction(({ name, oldKey }) =>
    document.title.includes(name) && document.querySelector('.studio').dataset.documentKey !== oldKey,
  { name: shortLoop.name, oldKey });
  assert.equal(await loop.getAttribute('aria-pressed'), 'true', 'Opening the 50 ms fixture must enable its saved cycle');
  await metronome.click();
  assert.equal(await metronome.getAttribute('aria-pressed'), 'true');

  await installProbe(page, 2, 100, true);
  await button('播放').click();
  await button('暂停').waitFor();
  await page.waitForFunction(() => window.__metronomeSmoke.elapsedPulseCount() > 0);
  const shortStall = report.shortLoop = await stallRenderer(page, 'elapsedPulseCount');
  const sustainedShortLoop = shortStall.durationMs >= 5500 && shortStall.after - shortStall.before >= 109;
  if (!sustainedShortLoop) {
    Object.assign(shortStall, await page.evaluate(() => window.__metronomeSmoke.readPulses()));
  }
  assert(sustainedShortLoop,
    'At least 109 queued 50 ms pulses must elapse during the 5.5 s stall');
  await page.waitForFunction(count => window.__metronomeSmoke.elapsedPulseCount() >= count, Math.max(111, shortStall.after + 1));
  const live = await page.evaluate(() => window.__metronomeSmoke.readPulses());
  Object.assign(shortStall, live);
  checkDeadlines('50 ms short-loop first group', [{ when: live.firstWhen, now: live.firstNow }]);
  checkDeadlines('50 ms short-loop beats', live.pulses, false);
  assert(live.injectedMs >= 100 && live.delayedWhen > live.firstWhen && live.delayedWhen <= live.pulses.at(-1).when,
    'The checked sequence must include the voice whose creation took 100 ms');
  assert(live.peakVoices <= 96, `The 50 ms loop queued ${live.peakVoices} live voices`);
  for (const [index, pulse] of live.pulses.entries()) {
    assert.equal(pulse.gain, .16, `Unexpected gain at short-loop beat ${index + 1}`);
    assert.equal(pulse.hz, 1500, `Unexpected frequency at short-loop beat ${index + 1}`);
    assert(pulse.now <= pulse.when, `Late submission at short-loop beat ${index + 1}`);
    assert(Math.abs(pulse.when - live.firstWhen - index * .05) < .005, `Off-grid pulse at short-loop beat ${index + 1}`);
  }
  assert(await page.evaluate(() => window.__metronomeSmoke.pendingVoices()) > 0, 'Expected a queued short-loop group');
  await metronome.click();
  await page.waitForFunction(() => window.__metronomeSmoke.pendingVoices() === 0, null, { timeout: 2000 });
  assert.equal(await metronome.getAttribute('aria-pressed'), 'false');
  assert(await button('暂停').isVisible(), 'Disabling the metronome must keep the transport running');
  shortStall.canceled = true;
  await button('停止并回到起点').click();
  await page.evaluate(() => window.__metronomeSmoke.restore());
  console.log(`100 ms second-oscillator delay and 5.5 s renderer stall preserve ${live.pulses.length} consecutive 50 ms downbeats with ${live.peakVoices} peak live voices`);

  report.pulses = await checkMetronomePulses(page);
  assert.deepEqual(report.rendererErrors, []);
  assert.equal(report.deadlineFailures.length, 0, `Missed Web Audio submission deadlines: ${JSON.stringify(report.deadlineFailures)}`);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = String(error);
  throw error;
} finally {
  if (desktop) {
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
    await desktop.close().catch(() => {});
  }
  const filename = path.join(root, 'report.json');
  await writeFile(filename, JSON.stringify(report, null, 2));
  console.log(`${report.status}: ${filename}`);
}
