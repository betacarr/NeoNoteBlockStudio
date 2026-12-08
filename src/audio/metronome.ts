import { createMeterMap, type MeterMap, type MeterProject } from '../core/meter';
import type { TransportClock } from '../core/transport';

interface Click { at: number; accent: boolean }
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
    return { at: timing.seconds(candidate) + offset, accent };
  };
  const offset = cycle * period;
  return find(offset, Math.max(start, from - offset)) ?? (loop ? find(offset + period, start) : undefined);
}

// Keep clicks on the Web Audio clock through multi-second renderer stalls
// observed on cold Rosetta launches. All queued clicks can be
// cancelled immediately when the transport, meter or enable state changes.
const clickLookaheadSeconds = 8;
const maxQueuedClicks = 96;
const minimumClickSpacing = .025;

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
        this.schedule(context, first, clock, lead);
      }
    }
    return clock;
  }

  private schedule(context: AudioContext, click: Click, clock: TransportClock, startupLead?: number) {
    const voice = context.createOscillator(), envelope = context.createGain();
    voice.type = 'sine';
    voice.frequency.value = click.accent ? 1500 : 1000;
    voice.connect(envelope); envelope.connect(context.destination);
    voice.onended = () => { this.voices.delete(voice); voice.disconnect(); envelope.disconnect(); };
    this.next = click.at + Math.max(minimumClickSpacing, 2 * timeTolerance(click.at));
    const now = context.currentTime;
    if (startupLead !== undefined) clock.startedAt = now + startupLead;
    const when = clock.startedAt + (click.at - clock.from);
    // Expired beats must not pile up on the next beat after a renderer stall.
    if (now > when + timeTolerance(when)) {
      voice.disconnect(); envelope.disconnect();
      return;
    }
    envelope.gain.setValueAtTime(click.accent ? .16 : .09, when);
    envelope.gain.exponentialRampToValueAtTime(.001, when + .023);
    this.voices.add(voice);
    voice.start(when); voice.stop(when + .024);
  }

  pump(context: AudioContext) {
    const { clock, project } = this;
    if (!this.enabled || !clock || !project) return;
    const meter = this.meter ??= createMeterMap(project);
    // Freeze the horizon and bound node allocation even for very short loops.
    const horizon = context.currentTime - clock.startedAt + clock.from + clickLookaheadSeconds;
    while (this.voices.size < maxQueuedClicks) {
      const now = context.currentTime - clock.startedAt + clock.from;
      const click = nextMetronomeClick(meter, clock, Math.max(this.next, now, clock.from));
      if (!click || click.at > horizon) return;
      this.schedule(context, click, clock);
    }
  }
}
