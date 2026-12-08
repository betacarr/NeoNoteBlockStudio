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

  /** New playback only. Share one start time with the rest of the audio graph,
   * after cold Web Audio node creation, even if that took longer than the lead. */
  start(context: AudioContext, project: MeterProject, transport: Omit<TransportClock, 'startedAt'>, lead: number) {
    const clock = { ...transport, startedAt: context.currentTime + lead };
    this.configure(project, clock);
    if (this.enabled) {
      const meter = this.meter ??= createMeterMap(project);
      const first = nextMetronomeClick(meter, clock, clock.from);
      if (first && first.at <= clock.from + clickLookaheadSeconds) {
        this.schedule(context, first, clock, meter, lead);
      }
    }
    return clock;
  }

  private schedule(context: AudioContext, click: Click, clock: TransportClock, meter: MeterMap, startupLead?: number) {
    const voice = context.createOscillator(), envelope = context.createGain();
    voice.type = 'sine';
    voice.frequency.value = click.accent ? 1500 : 1000;
    voice.connect(envelope); envelope.connect(context.destination);
    voice.onended = () => { this.voices.delete(voice); voice.disconnect(); envelope.disconnect(); };
    this.next = nextSearchTime(click.at);
    const now = context.currentTime;
    if (startupLead !== undefined) clock.startedAt = now + startupLead;
    const when = clock.startedAt + (click.at - clock.from);
    // Expired beats must not pile up on the next beat after a renderer stall.
    if (now > when + timeTolerance(when)) {
      voice.disconnect(); envelope.disconnect();
      return;
    }
    // Prime a whole group on the first node too. A slow second allocation
    // must not consume the next beat of a 50 ms loop.
    const end = click.at + groupSeconds;
    let at = when;
    for (;;) {
      envelope.gain.setValueAtTime(click.accent ? .16 : .09, at);
      envelope.gain.exponentialRampToValueAtTime(.001, at + .023);
      if (this.next > end) break;
      const next = nextMetronomeClick(meter, clock, this.next);
      if (!next || next.at > end) break;
      // 24 ms is an integral number of cycles at both click frequencies.
      // Hold the oscillator at zero phase and silence it between pulses.
      envelope.gain.setValueAtTime(0, at + .024);
      voice.frequency.setValueAtTime(0, at + .024);
      click = next;
      this.next = nextSearchTime(click.at);
      at = clock.startedAt + (click.at - clock.from);
      voice.frequency.setValueAtTime(click.accent ? 1500 : 1000, at);
    }
    this.voices.add(voice);
    voice.start(when); voice.stop(at + .024);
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
      this.schedule(context, click, clock, meter);
    }
  }
}
