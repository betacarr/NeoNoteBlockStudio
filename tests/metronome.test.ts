import { describe, expect, it } from 'vitest';
import { nextMetronomeClick, PlaybackMetronome } from '../src/audio/metronome';
import { createMeterMap } from '../src/core/meter';
import { commandForShortcut, inspectShortcuts } from '../src/core/shortcuts';
import { createTempoMap } from '../src/core/time';

const project = {
  ppq: 480,
  tempos: [{ tick: 0, bpm: 120 }, { tick: 960, bpm: 60 }],
  timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }, { tick: 1080, numerator: 3, denominator: 8 }],
};
const meter = createMeterMap(project);
const clock = { timing: createTempoMap(project), startedAt: 0, from: 0, endTick: 2520, loop: false };

describe('playback metronome', () => {
  it('plays the correct beat after a seek and accents new measures across tempo and meter changes', () => {
    const click = (from: number) => nextMetronomeClick(meter, clock, from);
    expect(click(0)).toEqual({ at: 0, accent: true });
    expect(click(.1)).toEqual({ at: .5, accent: false });
    expect(click(.9)).toEqual({ at: 1, accent: false });
    expect(click(1.01)).toEqual({ at: 1.25, accent: true });
    expect(click(1.26)).toEqual({ at: 1.75, accent: false });
    expect(click(2.26)).toEqual({ at: 2.75, accent: true });
    expect(click(4.25)).toBeUndefined();
  });

  it('wraps a cycle without inventing a beat at a mid-beat locator or repeating its exclusive end', () => {
    const cycle = { ...clock, loop: true, startTick: 120, endTick: 960 };
    expect(nextMetronomeClick(meter, cycle, .125)).toEqual({ at: .5, accent: false });
    expect(nextMetronomeClick(meter, cycle, .99)).toEqual({ at: 1.375, accent: false });
    expect(nextMetronomeClick(meter, cycle, 1.38)).toEqual({ at: 2.25, accent: false });
    expect(nextMetronomeClick(meter, { ...cycle, endTick: 240 }, .125)).toBeUndefined();
    const downbeatCycle = { ...cycle, startTick: 1080, endTick: 1800 };
    expect(nextMetronomeClick(meter, downbeatCycle, 2.5)).toEqual({ at: 2.75, accent: true });
  });

  it('uses the same rounded beat boundaries as the ruler with odd PPQ and eighth-note beats', () => {
    const odd = { ...project, ppq: 481, timeSignatures: [{ tick: 0, numerator: 3, denominator: 8 }] };
    const timing = createTempoMap(odd), meter = createMeterMap(odd);
    const clock = { timing, startedAt: 0, from: 0, endTick: 1500, loop: false };
    expect(nextMetronomeClick(meter, clock, timing.seconds(100))).toEqual({ at: timing.seconds(241), accent: false });
    expect(nextMetronomeClick(meter, clock, timing.seconds(723))).toEqual({ at: timing.seconds(962), accent: false });
  });

  it('uses K in the Logic preset and honors an existing custom assignment', () => {
    const defaults = inspectShortcuts('logic', {}, 'darwin');
    expect(commandForShortcut('K', defaults.effective, 'darwin')).toBe('metronome');
    const customized = inspectShortcuts('logic', { draw: 'K' }, 'darwin');
    expect(customized.issues).toEqual([]);
    expect(commandForShortcut('K', customized.effective, 'darwin')).toBe('draw');
  });
});

describe('live metronome scheduling', () => {
  const bpm = 136.67, beat = 60 / bpm;
  const grid = { ppq: 960, tempos: [{ tick: 0, bpm }], timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }] };
  const transport = { timing: createTempoMap(grid), startedAt: 10, from: 0, endTick: 64 * grid.ppq, loop: false };

  function fixture(firstNodeDelay = 0) {
    const clicks: { at: number; stop: number; hz: number }[] = [];
    let now = transport.startedAt;
    const context = {
      get currentTime() { return now; },
      destination: {},
      createGain: () => ({ connect() {}, disconnect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }),
      createOscillator() {
        now += firstNodeDelay; firstNodeDelay = 0;
        const click = { at: 0, stop: Infinity, hz: 0 };
        return {
          frequency: { value: 0 }, connect() {}, disconnect() {},
          start(at: number) { click.at = at; click.hz = this.frequency.value; clicks.push(click); },
          // Web Audio replaces a pending scheduled stop with an immediate stop on cancellation.
          stop(at = now) { click.stop = at; },
        };
      },
    } as unknown as AudioContext;
    const metronome = new PlaybackMetronome();
    metronome.configure(grid, transport);
    metronome.setEnabled(true);
    const pump = (elapsed: number) => { now = transport.startedAt + elapsed; metronome.pump(context); };
    const audible = () => clicks.filter(click => click.stop > click.at);
    return { metronome, context, clicks, pump, audible };
  }

  it.each([.03, .05])('anchors the first accent after cold node setup with a %s s transport lead', lead => {
    const { metronome, context, clicks } = fixture(.2);
    const clock = metronome.start(context, grid, transport, lead);
    expect(clock.startedAt).toBeCloseTo(transport.startedAt + .2 + lead, 8);
    expect(clicks[0]).toMatchObject({ at: clock.startedAt, hz: 1500 });
    metronome.pump(context);
    expect(clicks[1].at).toBeCloseTo(clock.startedAt + beat, 8);
    expect(clicks[1].hz).toBe(1000);
  });

  it.each([208, 1739, 5500])('keeps every 4/4 beat and accent across a %i ms renderer stall', stall => {
    const { pump, audible } = fixture();
    // The last pump falls just outside the old 150 ms window for beat two.
    for (let ms = 0; ms <= 275; ms += 25) pump(ms / 1000);
    for (let ms = 275 + stall; ms < 20 * beat * 1000; ms += 25) pump(ms / 1000);
    const played = audible().filter(click => click.at < transport.startedAt + 19.5 * beat);
    expect(played).toHaveLength(20);
    played.forEach(({ at, hz }, i) => {
      expect(at).toBeCloseTo(transport.startedAt + i * beat, 8);
      expect(hz).toBe(i % 4 === 0 ? 1500 : 1000);
    });
  });

  it('cancels queued clicks on disable and resumes on the next beat exactly once', () => {
    const { metronome, clicks, pump, audible } = fixture();
    pump(0);
    pump(.1);
    expect(clicks.length).toBeGreaterThan(1);
    metronome.setEnabled(false);
    const before = clicks.length;
    pump(1.1);
    expect(clicks).toHaveLength(before);
    expect(audible()).toHaveLength(1);
    metronome.setEnabled(true);
    pump(1.1);
    pump(1.1);
    const resumed = audible().slice(1);
    expect(resumed.length).toBeGreaterThan(0);
    resumed.forEach(({ at }, i) => expect(at).toBeCloseTo(transport.startedAt + (i + 3) * beat, 8));
  });

  it('discards the old schedule on reconfigure and leaves no future clicks after stop', () => {
    const { metronome, clicks, pump, audible } = fixture();
    pump(0);
    pump(.1);
    metronome.configure(grid, { ...transport, startedAt: transport.startedAt + .2, from: 4 * beat });
    pump(.2);
    const replacement = audible().slice(1);
    expect(replacement.length).toBeGreaterThan(1);
    replacement.forEach(({ at }, i) => expect(at).toBeCloseTo(transport.startedAt + .2 + i * beat, 8));
    pump(.3);
    metronome.stop();
    const before = clicks.length;
    pump(3);
    expect(clicks).toHaveLength(before);
    expect(audible()).toHaveLength(2);
  });

  it('bounds queued nodes even for short loops and repeated refills at the same instant', () => {
    const { metronome, clicks, pump } = fixture();
    metronome.configure(grid, { ...transport, loop: true, endTick: 120 });
    for (let i = 0; i < 10; i++) pump(0);
    expect(clicks.length).toBeGreaterThan(1);
    expect(clicks.length).toBeLessThanOrEqual(96);
    clicks.forEach(({ at, hz }, i) => {
      expect(at).toBeCloseTo(transport.startedAt + i * beat / 8, 8);
      expect(hz).toBe(1500);
    });
  });

  it('skips missed beats after a stall longer than the queue without a catch-up burst', () => {
    const { pump, clicks } = fixture();
    pump(0);
    expect(clicks.at(-1)!.at - transport.startedAt).toBeLessThanOrEqual(8);
    const before = clicks.length;
    pump(20.5 * beat);
    pump(20.5 * beat);
    const resumed = clicks.slice(before);
    expect(resumed.length).toBeGreaterThan(0);
    resumed.forEach(({ at }, i) => expect(at).toBeCloseTo(transport.startedAt + (21 + i) * beat, 8));
  });
});
