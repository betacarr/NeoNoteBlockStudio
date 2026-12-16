import { createMeterMap, type MeterMap, type MeterProject } from '../core/meter';
import type { TransportClock } from '../core/transport';

interface Click { at: number; accent: boolean }
const minimumClickSpacing = .025;
const timeTolerance = (time: number) => Math.max(1e-9, Math.abs(time) * Number.EPSILON * 4);

/** Project seconds increase across repetitions, just as they do for note scheduling. */
export function nextMetronomeClick(meter: MeterMap, clock: TransportClock, from: number): Click | undefined {
  const { timing, endTick, loop } = clock, startTick = clock.startTick ?? 0;
  const start = timing.seconds(startTick), end = timing.seconds(endTick), period = end - start;
  if (period <= 0) return;
  const cycle = loop ? Math.max(0, Math.floor((from - start) / period)) : 0;
  const find = (offset: number, seconds: number): Click | undefined => {
    const tick = Math.max(startTick, timing.tick(seconds)), bar = meter.at(tick);
    let candidate = bar.beatStart, accent = candidate === bar.barStart;
    if (timing.seconds(candidate) < seconds - timeTolerance(seconds) || candidate < startTick) {
      candidate = bar.beatEnd;
      // MeterMap ends a beat early at a signature change.
      accent = candidate === bar.barEnd;
    }
    if (candidate >= endTick) return;
    const at = timing.seconds(candidate);
    // A subdivision just before the repeat must not consume the next
    // downbeat's 25 ms slot. Mid-beat loop starts have no such accent.
    if (loop && candidate > startTick && end - at < minimumClickSpacing - timeTolerance(end)
      && meter.at(startTick).barStart === startTick) return;
    return { at: at + offset, accent };
  };
  const offset = cycle * period;
  return find(offset, Math.max(start, from - offset)) ?? (loop ? find(offset + period, start) : undefined);
}

// Keep clicks on the Web Audio clock through multi-second renderer stalls
// observed on cold Rosetta launches. All queued clicks can be
// cancelled immediately when the transport, meter or enable state changes.
const clickLookaheadSeconds = 8;
// Group nearby pulses on one oscillator. Even a 50 ms loop can then
// cover the lookahead without increasing the live voice budget.
const groupSeconds = .125;
const maxQueuedVoices = 96;
const nextSearchTime = (at: number) => at + Math.max(minimumClickSpacing, 2 * timeTolerance(at));

/** Monitor clicks use their own live output and never enter an offline render. */
export class PlaybackMetronome {
  private enabled = false;
  private project?: MeterProject;
  private meter?: MeterMap;
  private clock?: TransportClock;
  private next = 0;
  private voices = new Set<OscillatorNode>();

  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) this.clearClicks();
  }

  configure(project: MeterProject, clock: TransportClock) {
    this.clearClicks();
    if (project.ppq !== this.project?.ppq || project.timeSignatures !== this.project?.timeSignatures) this.meter = undefined;
    this.project = project;
    this.clock = clock;
  }

  stop() {
    this.clearClicks();
    this.project = this.clock = this.meter = undefined;
  }

  private clearClicks() {
    for (const voice of this.voices) voice.stop();
    this.voices.clear();
    this.next = 0;
  }

  /** Prepare close neighbours before anchoring the clock shared with samples.
   * At 50 ms per pulse the second node is needed only 150 ms after the first. */
  start(context: AudioContext, project: MeterProject, transport: Omit<TransportClock, 'startedAt'>, lead: number) {
    const clock = { ...transport, startedAt: context.currentTime + lead };
    this.configure(project, clock);
    if (!this.enabled) return clock;
    const meter = this.meter ??= createMeterMap(project);
    const first = nextMetronomeClick(meter, clock, clock.from);
    if (!first || first.at > clock.from + clickLookaheadSeconds) return clock;

    const groups = [this.prepare(context, first, clock, meter)];
    const next = nextMetronomeClick(meter, clock, this.next);
    if (next && next.at <= clock.from + 2 * groupSeconds) {
      groups.push(this.prepare(context, next, clock, meter));
    }

    // Even the first AudioParam writes can take longer than the entire lead
    // on a cold renderer. Re-arm only unstarted nodes, before publishing the
    // shared time. The normal path keeps the original 30/50 ms lead.
    let allowance = lead;
    for (let attempt = 0; ; attempt++) {
      const now = context.currentTime;
      clock.startedAt = now + allowance;
      for (const group of groups) group.arm();
      if (groups[0].start(lead / 2)) break;
      const elapsed = context.currentTime - now;
      if (attempt === 2) {
        for (const group of groups) group.disconnect();
        throw new Error('无法在节拍器起播前完成音频调度，请重试。');
      }
      for (const group of groups) group.reset();
      allowance = lead + elapsed;
    }
    if (groups[1]) this.submitNext(groups[1]);
    return clock;
  }

  private prepare(context: AudioContext, first: Click, clock: TransportClock, meter: MeterMap) {
    const pulses = [first];
    this.next = nextSearchTime(first.at);
    while (this.next <= first.at + groupSeconds) {
      const next = nextMetronomeClick(meter, clock, this.next);
      if (!next || next.at > first.at + groupSeconds) break;
      pulses.push(next);
      this.next = nextSearchTime(next.at);
    }
    const voice = context.createOscillator(), envelope = context.createGain();
    voice.type = 'sine';
    voice.frequency.value = first.accent ? 1500 : 1000;
    voice.connect(envelope); envelope.connect(context.destination);
    const disconnect = () => { voice.disconnect(); envelope.disconnect(); };
    voice.onended = () => { this.voices.delete(voice); disconnect(); };
    const time = (click: Click) => clock.startedAt + (click.at - clock.from);
    return {
      first,
      disconnect,
      reset() {
        envelope.gain.cancelScheduledValues(0);
        voice.frequency.cancelScheduledValues(0);
        voice.frequency.value = first.accent ? 1500 : 1000;
      },
      arm() {
        for (let i = 0; i < pulses.length; i++) {
          const click = pulses[i], at = time(click);
          if (i) voice.frequency.setValueAtTime(click.accent ? 1500 : 1000, at);
          envelope.gain.setValueAtTime(click.accent ? .16 : .09, at);
          envelope.gain.exponentialRampToValueAtTime(.001, at + .023);
          if (i + 1 < pulses.length) {
            // 24 ms is an integral number of cycles at both click frequencies.
            envelope.gain.setValueAtTime(0, at + .024);
            voice.frequency.setValueAtTime(0, at + .024);
          }
        }
      },
      start: (reserve = 0) => {
        const when = time(first);
        // Keep time for the samples and reference track even after a seek
        // where the first metronome click is later than the transport.
        const deadline = reserve ? clock.startedAt - reserve : when;
        if (context.currentTime > deadline + timeTolerance(deadline)) return false;
        voice.start(when);
        this.voices.add(voice);
        voice.stop(time(pulses[pulses.length - 1]) + .024);
        return true;
      },
    };
  }

  private submitNext(group: ReturnType<PlaybackMetronome['prepare']>) {
    if (group.start()) return;
    // A refill may expire during allocation. Skip only its first pulse so
    // the next search can still recover the rest of this dense group.
    group.disconnect();
    this.next = nextSearchTime(group.first.at);
  }

  pump(context: AudioContext) {
    const { clock, project } = this;
    if (!this.enabled || !clock || !project) return;
    const meter = this.meter ??= createMeterMap(project);
    // Only start groups that fit in the horizon. Otherwise frequent refills
    // would fragment the final group into one oscillator per pulse.
    const horizon = context.currentTime - clock.startedAt + clock.from + clickLookaheadSeconds;
    while (this.voices.size < maxQueuedVoices) {
      const now = context.currentTime - clock.startedAt + clock.from;
      const click = nextMetronomeClick(meter, clock, Math.max(this.next, now, clock.from));
      if (!click || click.at + groupSeconds > horizon) return;
      const group = this.prepare(context, click, clock, meter);
      group.arm();
      this.submitNext(group);
    }
  }
}
