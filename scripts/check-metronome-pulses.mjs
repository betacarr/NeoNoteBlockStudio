import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Render the checkout's scheduler with Chromium's real AudioParam automation.
// The separate live test observes the app bundle. This check counts audible
// envelopes, not oscillator starts, because dense clicks share an oscillator.
export async function checkMetronomePulses(page) {
  const result = await build({
    stdin: {
      contents: "export { PlaybackMetronome } from './src/audio/metronome'; export { createTempoMap } from './src/core/time';",
      resolveDir: process.cwd(),
    },
    bundle: true, format: 'iife', globalName: 'scheduler', write: false,
  });
  const render = async ({ PlaybackMetronome, createTempoMap }) => {
    const rate = 48000, step = rate / 20, count = 150;
    const reports = [];
    for (const bpm of [120, 1200]) {
      const project = { ppq: 960, tempos: [{ tick: 0, bpm }], timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }] };
      const context = new OfflineAudioContext(1, (count + 1) * step, rate);
      const metronome = new PlaybackMetronome();
      metronome.setEnabled(true);
      // A 50 ms single-downbeat loop and a 4/4 bar with 50 ms beats.
      metronome.start(context, project, {
        timing: createTempoMap(project), from: 0, endTick: bpm === 120 ? 96 : 3840, loop: true,
      }, .05);
      metronome.pump(context);
      // No further renderer ticks during the entire 7.5 second recording.
      const samples = (await context.startRendering()).getChannelData(0);
      let wrongPeaks = 0, extraPulses = 0;
      for (let i = 0; i < count; i++) {
        const at = (i + 1) * step;
        const peak = Math.max(...samples.subarray(at, at + 240));
        const accent = bpm === 120 || i % 4 === 0;
        if (accent ? !(peak > .14 && peak <= .161) : !(peak > .075 && peak <= .091)) wrongPeaks++;
        if (samples.subarray(at + rate / 40, at + step).some(value => Math.abs(value) > 1e-5)) extraPulses++;
      }
      reports.push({ bpm, count, wrongPeaks, extraPulses });
    }
    return reports;
  };
  const reports = await page.evaluate('(() => { ' + result.outputFiles[0].text + '\nreturn (' + render.toString() + ')(scheduler); })()');
  for (const report of reports) {
    assert.equal(report.wrongPeaks, 0, JSON.stringify(report));
    assert.equal(report.extraPulses, 0, JSON.stringify(report));
  }
  console.log('Dense metronome PCM checks', JSON.stringify(reports));
  return reports;
}
