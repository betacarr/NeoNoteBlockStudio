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

  function fixture(firstNodeDelay = 0, secondNodeDelay = 0, firstEnvelopeDelay = 0) {
    const clicks: { at: number; stop: number; hz: number; submittedAt: number }[] = [];
    let now = transport.startedAt;
    const voices = new Set<{ end: number; onended: () => void }>();
    const context = {
      get currentTime() { return now; },
      destination: {},
      createGain() {
        const pulses: number[] = [];
        return { pulses, connect() {}, disconnect() {}, gain: {
          setValueAtTime(value: number, at: number) { if (value > 0) pulses.push(at); },
          exponentialRampToValueAtTime() { now += firstEnvelopeDelay; firstEnvelopeDelay = 0; },
          cancelScheduledValues(from: number) { while (pulses.length && pulses.at(-1)! >= from) pulses.pop(); },
        } };
      },
      createOscillator() {
        now += firstNodeDelay; firstNodeDelay = secondNodeDelay; secondNodeDelay = 0;
        const changes = new Map<number, number>();
        let pulses: number[] = [];
        const scheduled: typeof clicks = [];
        return {
          end: Infinity, onended() {},
          frequency: {
            value: 0,
            setValueAtTime(value: number, at: number) { changes.set(at, value); },
            cancelScheduledValues(from: number) { for (const time of changes.keys()) if (time >= from) changes.delete(time); },
          },
          connect(output: { pulses: number[] }) { pulses = output.pulses; }, disconnect() {},
          start(at: number) {
            expect(pulses[0]).toBe(at);
            voices.add(this);
            for (const time of pulses) {
              const click = { at: time, submittedAt: now, stop: Infinity, hz: changes.get(time) ?? this.frequency.value };
              scheduled.push(click); clicks.push(click);
            }
          },
          stop(at = now) {
            this.end = at;
            for (const click of scheduled) click.stop = at;
          },
        };
      },
    } as unknown as AudioContext;
    const metronome = new PlaybackMetronome();
    metronome.configure(grid, transport);
    metronome.setEnabled(true);
    const pump = (elapsed: number) => {
      now = transport.startedAt + elapsed;
      for (const voice of voices) if (voice.end <= now) { voices.delete(voice); voice.onended(); }
      metronome.pump(context);
    };
    const audible = () => clicks.filter(click => click.stop > click.at);
    return { metronome, context, clicks, pump, audible, voices };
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

  it.each([.03, .05])('submits the first group and 18 accented beats on time after cold automation (%s s lead)', lead => {
    const { metronome, context, audible, pump } = fixture(.2, .1, .16);
    const clock = metronome.start(context, grid, transport, lead);
    metronome.pump(context);
    pump(clock.startedAt - transport.startedAt + 5.501);
    const played = audible().slice(0, 18);
    expect(played).toHaveLength(18);
    played.forEach(({ at, submittedAt, hz }, i) => {
      expect(submittedAt).toBeLessThan(at);
      expect(at).toBeCloseTo(clock.startedAt + i * beat, 8);
      expect(hz).toBe(i % 4 === 0 ? 1500 : 1000);
    });
  });

  it.each([96, 3840])('keeps every 50 ms pulse across a cold first envelope and slow second node (%i ticks)', endTick => {
    const { metronome, context, audible, pump, voices } = fixture(0, .1, .16);
    const project = { ...grid, tempos: [{ tick: 0, bpm: endTick === 96 ? 120 : 1200 }] };
    const clock = metronome.start(context, project, { timing: createTempoMap(project), from: 0, endTick, loop: true }, .05);
    metronome.pump(context);
    const start = clock.startedAt - transport.startedAt;
    for (const elapsed of [5.501, 11.002]) {
      pump(start + elapsed);
      expect(voices.size).toBeLessThanOrEqual(96);
      const played = audible().filter(c => c.at <= context.currentTime);
      expect(played).toHaveLength(Math.floor(elapsed / .05) + 1);
      played.forEach(({ at, submittedAt, hz }, i) => {
        expect(submittedAt).toBeLessThan(at);
        expect(at).toBeCloseTo(clock.startedAt + i * .05, 8);
        expect(hz).toBe(endTick === 96 || i % 4 === 0 ? 1500 : 1000);
      });
    }
    metronome.setEnabled(false);
    expect(audible().every(c => c.at <= context.currentTime)).toBe(true);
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
    const { metronome, clicks, pump, voices } = fixture();
    metronome.configure(grid, { ...transport, loop: true, endTick: 120 });
    for (let i = 0; i < 10; i++) pump(0);
    expect(clicks.length).toBeGreaterThan(1);
    expect(voices.size).toBeLessThanOrEqual(96);
    clicks.forEach(({ at, hz }, i) => {
      expect(at).toBeCloseTo(transport.startedAt + i * beat / 8, 8);
      expect(hz).toBe(1500);
    });
  });

  it('primes the shortest loop through a slow second oscillator allocation', () => {
    const { metronome, context, pump, audible } = fixture(0, .1);
    const project = { ...grid, tempos: [{ tick: 0, bpm: 120 }] };
    const clock = metronome.start(context, project, { timing: createTempoMap(project), from: 0, endTick: 96, loop: true }, .03);
    const start = clock.startedAt - transport.startedAt;
    metronome.pump(context);
    pump(start + 5.601);
    const played = audible().filter(c => c.at <= context.currentTime);
    expect(played).toHaveLength(113);
    played.forEach((c, i) => expect(c.at).toBeCloseTo(clock.startedAt + i * .05, 8));
  });

  it.each([96, 120])('covers a %i tick cycle through repeated 5.5 second stalls without exhausting 96 voices', endTick => {
    const { metronome, context, pump, audible, voices } = fixture();
    const project = { ...grid, tempos: [{ tick: 0, bpm: 120 }] };
    const timing = createTempoMap(project), period = timing.seconds(endTick);
    const clock = metronome.start(context, project, { timing, from: 0, endTick, loop: true }, .05);
    for (const elapsed of [0, 5.551, 11.052, 16.553]) {
      pump(elapsed);
      expect(voices.size).toBeLessThanOrEqual(96);
      const played = audible().filter(c => c.at <= context.currentTime);
      expect(played).toHaveLength(Math.max(0, Math.floor((context.currentTime - clock.startedAt) / period) + 1));
      played.forEach((c, i) => {
        expect(c.at).toBeCloseTo(clock.startedAt + i * period, 8);
        expect(c.hz).toBe(1500);
      });
    }
    metronome.stop();
    expect(audible().every(c => c.at <= context.currentTime)).toBe(true);
  });

  it('reserves the loop downbeat when a subdivision would overlap it', () => {
    const { metronome, context, pump, audible } = fixture();
    const project = { ppq: 960, tempos: [{ tick: 0, bpm: 120 }], timeSignatures: [{ tick: 0, numerator: 4, denominator: 128 }] };
    const clock = metronome.start(context, project, { timing: createTempoMap(project), from: 0, endTick: 96, loop: true }, .05);
    pump(0);
    pump(5.551);
    const played = audible().filter(c => c.at <= context.currentTime);
    const downbeats = played.filter(c => c.hz === 1500);
    expect(downbeats).toHaveLength(111);
    downbeats.forEach((c, i) => expect(c.at).toBeCloseTo(clock.startedAt + i * .05, 8));
    for (let i = 1; i < played.length; i++) expect(played[i].at - played[i - 1].at).toBeGreaterThanOrEqual(.025 - 1e-9);
  });

  it('preserves accent changes inside dense groups and cancels all future pulses when disabled', () => {
    const { metronome, context, pump, audible, voices } = fixture();
    const project = { ...grid, tempos: [{ tick: 0, bpm: 1200 }] };
    metronome.start(context, project, { timing: createTempoMap(project), from: 0, endTick: 3840, loop: true }, .05);
    for (let i = 0; i <= 100; i++) pump(i * .025);
    expect(voices.size).toBeLessThanOrEqual(96);
    pump(8.001);
    metronome.setEnabled(false);
    const played = audible();
    expect(played).toHaveLength(160);
    played.forEach((c, i) => {
      expect(c.at).toBeCloseTo(transport.startedAt + .05 + i * .05, 8);
      expect(c.hz).toBe(i % 4 === 0 ? 1500 : 1000);
    });
  });

  it('recovers the remaining downbeats when the first pulse of a refill expires', () => {
    const { metronome, pump, audible } = fixture(.01);
    const project = { ...grid, tempos: [{ tick: 0, bpm: 120 }] };
    metronome.configure(project, { ...transport, timing: createTempoMap(project), endTick: 96, loop: true });
    pump(0);
    const recovered = audible().slice(0, 18);
    expect(recovered).toHaveLength(18);
    recovered.forEach(({ at, submittedAt, hz }, i) => {
      expect(at).toBeCloseTo(transport.startedAt + (i + 1) * .05, 8);
      expect(submittedAt).toBeLessThan(at);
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
