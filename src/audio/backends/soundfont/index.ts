import type { BasicSoundBank, SpessaSynthProcessor } from 'spessasynth_core';
import type { BankInfo } from '../../../agent/protocol';
import type { Project, Track, FlatNote } from '../../../core/types';
import { createTempoMap } from '../../../core/time';
import type { InstrumentBackend, VoiceRequest } from '../instrument';
import { monitorBackend } from '../instrument';
import { legacyMidiProgram } from './legacy-program';

type Source = { list(): Promise<BankInfo[]>; read(id: string): Promise<Uint8Array> };
type Instance = { soundfontId?: string; bankId: string; synth: SpessaSynthProcessor };
const BANK_CACHE_LIMIT = 4;
let library: Promise<typeof import('spessasynth_core')> | undefined;
const synthLibrary = () => library ??= import('spessasynth_core').then((lib) => {
  lib.SpessaLog.setLogLevel(false, false, false);
  return lib;
});
const desktopSource: Source = {
  list: async () => (await window.desktop?.agent?.banks()) ?? [],
  read: async (id) => {
    if (!window.desktop?.agent) throw Error('桌面音色库不可用');
    return window.desktop.agent.bank(id);
  },
};
export function monitorPreset(p: Project, t: Track, n: FlatNote) {
  const bank = t.monitor?.bank ?? (t.midiChannel === 9 ? 128 : 0);
  const instrument = p.instruments.find((i) => i.id === n.effectiveInstrument);
  const source =
    n.sourceProgram ??
    legacyMidiProgram(p, t, n) ??
    (bank === 128 ? t.sourceProgram : ((n.instrumentId ? instrument?.gmProgram : undefined) ?? t.sourceProgram));
  return { bank, program: t.monitor?.program ?? source ?? (bank === 128 ? 0 : (instrument?.gmProgram ?? 0)) };
}
export class SoundfontBackend implements InstrumentBackend {
  readonly id = 'soundfont';
  private banks = new Map<string, BasicSoundBank>();
  private loadingBanks = new Map<string, Promise<BasicSoundBank>>();
  private synths = new Map<string, WeakRef<SpessaSynthProcessor>>();
  // A prepared snapshot pins its track's selected bank during playback or rendering.
  private instances = new WeakMap<Project, Map<string, Instance>>();
  private preparing = new Map<string, Promise<SpessaSynthProcessor>>();
  private defaultId?: string;
  ready(p: Project) {
    const previous = this.instances.get(p), instances = new Map<string, Instance>();
    for (const track of p.tracks) {
      if (track.kind === 'audio' || monitorBackend(p, track) !== 'soundfont') continue;
      const soundfontId = track.monitor?.soundfontId;
      const prepared = previous?.get(track.id);
      const bankId = soundfontId ?? (prepared?.soundfontId === undefined ? prepared?.bankId : undefined) ?? this.defaultId;
      if (!bankId) return false;
      const synth = prepared?.bankId === bankId ? prepared.synth : this.synths.get(bankId)?.deref();
      if (!synth) return false;
      instances.set(track.id, { soundfontId, bankId, synth });
    }
    this.instances.set(p, instances);
    return true;
  }
  private buffers = new Map<string, AudioBuffer>();
  private cacheFrames = 0;
  constructor(
    private output: (v: VoiceRequest, source: AudioBufferSourceNode, gain: GainNode, pan: StereoPannerNode) => void,
    private source: Source = desktopSource,
  ) {}
  private bank(id: string) {
    const cached = this.banks.get(id);
    if (cached) {
      this.banks.delete(id);
      this.banks.set(id, cached);
      return Promise.resolve(cached);
    }
    let pending = this.loadingBanks.get(id);
    if (!pending) {
      pending = Promise.all([synthLibrary(), this.source.read(id)])
        .then(([lib, bytes]) => {
          const buffer = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer : new Uint8Array(bytes).buffer;
          const bank = lib.SoundBankLoader.fromArrayBuffer(buffer);
          this.banks.set(id, bank);
          if (this.banks.size > BANK_CACHE_LIMIT) this.banks.delete(this.banks.keys().next().value!);
          return bank;
        })
        .finally(() => this.loadingBanks.delete(id));
      this.loadingBanks.set(id, pending);
    }
    return pending;
  }
  async presets(id: string) {
    return (await this.bank(id)).presets.map((p) => ({
      name: p.name,
      program: p.program,
      bank: p.isGMGSDrum ? 128 : p.bankMSB * 128 + p.bankLSB,
    }));
  }
  private prepareSynth(id: string) {
    let pending = this.preparing.get(id);
    if (!pending) {
      pending = Promise.all([synthLibrary(), this.bank(id)])
        .then(async ([{ SpessaSynthProcessor }, bank]) => {
          const instance = new SpessaSynthProcessor(44100, { effectsEnabled: false, eventsEnabled: false });
          instance.soundBankManager.addSoundBank(bank, 'main');
          await instance.ready;
          this.synths.set(id, new WeakRef(instance));
          return instance;
        })
        .finally(() => this.preparing.delete(id));
      this.preparing.set(id, pending);
    }
    return pending;
  }
  async prepare(p: Project) {
    const tracks = p.tracks.filter((t) => t.kind !== 'audio' && monitorBackend(p, t) === 'soundfont');
    if (!tracks.length) return;
    let defaultId: string | undefined;
    if (tracks.some((t) => t.monitor?.soundfontId === undefined)) {
      defaultId = (await this.source.list())[0]?.id;
      this.defaultId = defaultId;
    }
    for (const [id, ref] of this.synths) if (!ref.deref()) this.synths.delete(id);
    const instances = new Map<string, Instance>();
    for (const track of tracks) {
      const soundfontId = track.monitor?.soundfontId, bankId = soundfontId ?? defaultId;
      if (!bankId) throw Error('请在设置中添加 SF2、SF3、系统 DLS 或下载默认 GM 音色');
      const synth = this.synths.get(bankId)?.deref() ?? await this.prepareSynth(bankId);
      instances.set(track.id, { soundfontId, bankId, synth });
    }
    this.instances.set(p, instances);
  }
  private buffer(context: BaseAudioContext, p: Project, t: Track, n: FlatNote, sourceVelocity: number) {
    const instance = this.instances.get(p)?.get(t.id);
    if (!instance) throw Error('监听音色库尚未载入');
    const { bankId, synth } = instance;
    const { bank, program } = monitorPreset(p, t, n),
      channel = bank === 128 ? 9 : 0;
    const tempo = createTempoMap(p),
      duration = tempo.seconds(n.absoluteTick + n.duration) - tempo.seconds(n.absoluteTick),
      rate = 44100;
    const hold = Math.max(1, Math.round(duration * rate)),
      velocity = Math.max(1, Math.round(sourceVelocity * 127));
    if (hold > rate * 300) throw Error('GM 单音超过五分钟，请缩短音符');
    const key = [bankId, bank, program, n.midi, velocity, hold].join('/');
    const hit = this.buffers.get(key);
    if (hit) return hit;
    synth.stopAll(true);
    synth.midiChannels[channel].setDrums(channel === 9);
    synth.controllerChange(channel, 0, channel === 9 ? 0 : bank >> 7);
    synth.controllerChange(channel, 32, channel === 9 ? 0 : bank & 127);
    synth.programChange(channel, program);
    synth.noteOn(channel, n.midi, velocity);
    const size = hold + rate * 4,
      left = new Float32Array(size),
      right = new Float32Array(size);
    let frame = 0;
    while (frame < size) {
      if (frame === hold) synth.noteOff(channel, n.midi);
      const count = Math.min(128, (frame < hold ? hold : size) - frame);
      synth.process(left, right, frame, count);
      frame += count;
      if (frame >= hold && !synth.voiceCount) break;
    }
    const result = context.createBuffer(2, frame, rate);
    result.copyToChannel(left.subarray(0, frame), 0);
    result.copyToChannel(right.subarray(0, frame), 1);
    while (this.cacheFrames + frame > 8_000_000 && this.buffers.size) {
      const first = this.buffers.keys().next().value!;
      this.cacheFrames -= this.buffers.get(first)!.length;
      this.buffers.delete(first);
    }
    if (frame <= 8_000_000) {
      this.buffers.set(key, result);
      this.cacheFrames += frame;
    }
    return result;
  }
  schedule(v: VoiceRequest) {
    const { context, project, note, when } = v,
      t = project.tracks.find((t) => t.id === note.trackId);
    if (!t || note.velocity <= 0) return;
    const source = context.createBufferSource(),
      gain = context.createGain(),
      pan = context.createStereoPanner();
    const sourceVelocity = note.velocity / (note.delaySource?.factor ?? 1);
    source.buffer = this.buffer(context, project, t, note, sourceVelocity);
    source.detune.value = note.detune;
    const offset = (v.offset ?? 0) * 2 ** (note.detune / 1200);
    if (offset >= source.buffer.duration) return;
    gain.gain.value = (note.gain / sourceVelocity) * project.audio.masterGain;
    pan.pan.value = note.effectivePan;
    source.connect(gain);
    gain.connect(pan);
    this.output(v, source, gain, pan);
    v.sources?.add(source);
    source.onended = () => {
      v.sources?.delete(source);
      source.disconnect();
      gain.disconnect();
      pan.disconnect();
    };
    source.start(when, offset);
  }
}
