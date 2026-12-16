import type { MidiEvent } from 'midi-file';
export type InstrumentId = string;
export interface DrumHit { id: string; instrumentId: InstrumentId; midi: number; offsetBeats: number; durationBeats: number; velocity: number }
export interface DrumMapping { id: string; trigger: number; name?: string; notes: DrumHit[] }
export interface DrumPreset { id: string; name: string; mappings: DrumMapping[] }
export interface StoredMidiEvent { id: string; tick: number; order: number; sourceTrack?: number; event: MidiEvent }
export interface Note {
  id: string;
  /** Non-destructive audition flag; original velocity remains editable. */
  muted?: boolean;
  tick: number;
  duration: number;
  midi: number;
  velocity: number;
  pan: number;
  detune: number;
  height: number;
  instrumentId?: InstrumentId;
  sourceProgram?: number;
  midiSource?: { onOrder: number; offOrder: number; releaseVelocity: number; offSourceTrack?: number };
}
export interface Pattern { id: string; name: string; length: number; notes: Note[]; midiEvents?: StoredMidiEvent[] }
export type BackendId = 'minecraft' | 'soundfont';
export interface Marker { id:string; tick:number; name:string; color?:string }
export interface Section { id:string; start:number; length:number; name:string; kind?:'intro'|'verse'|'chorus'|'bridge'|'outro'|'custom'; color?:string }
export interface Region {
  name?: string; color?: string;
  /** Local arrangement state; never mutes another use of the same pattern. */
  muted?: boolean;
  id: string; trackId: string; patternId: string;
  start: number; length: number; offset: number; loop: boolean;
  /** Split playback borders own expression messages on their right side only. */
  midiEndExclusive?: boolean;
  /** Chord positions share the region offset's unrolled source coordinates. */
  chords?: import('./chord-track').ChordRange[];
}
/** Missing in older projects: echo width is added to the dry pan.
 * Independent orders are wet taps only, not the original dry onset. */
export type DelayPanMode = 'relative' | 'left-right' | 'right-left' | 'center-left' | 'center-right';
export interface DelayEffect {
  enabled: boolean;
  mode: 'gate' | 'tail';
  timeUnit: 'beats' | 'seconds';
  interval: number; feedback: number; wet: number;
  panAmount?: number;
  panMode?: DelayPanMode;
  attack: number; decay: number; sustain: number; release: number;
  releaseOffset: number; tail: number;
}
export interface Track {
  monitor?: { backend:BackendId; soundfontId?:string; bank?:number; program?:number };
  kind?: 'notes' | 'audio';
  parentTrackId?: string;
  audioGroup?: { sourceClipId: string; collapsed: boolean };
  id: string; name: string; color: string; instrumentId: InstrumentId;
  volume: number; pan: number; muted: boolean; solo: boolean; locked: boolean;
  midiChannel?: number; sourceMidiTrack?: number; sourceProgram?: number;
  delay?: DelayEffect;
  drumPresetId?: string;
}
export interface Instrument {
  id: InstrumentId; name: string; englishName: string;
  nbsIndex?: number; sound?: string; assetId?: string; rootMidi: number;
  block: string; color: string; gmProgram: number;
}
/** Relative to the project's managed sidecar; never an arbitrary filesystem path. */
export interface AudioFileAsset { sha256: string; bytes: number; sampleRate: number; frames: number; channels: number; file: string }
export interface AudioClip {
  id: string; trackId: string; assetId: string; name: string; start: number;
  offsetSeconds: number; durationSeconds: number; muted?: boolean;
  analysis?: import('./audio-assist').AudioWorkspace;
  tempoAnalysis?: import('./audio-tempo').AudioTempoAnalysis;
  chords?: import('./audio-assist').AudioChord[];
  /** Source offset of the first instant represented by chords, before resizing. */
  chordOriginSeconds?: number;
  separation?: { role: string; sourceClipId: string; model: string };
}
export interface Asset { id: string; name: string; mime: string; data?: string; path?: string; sha1?: string; audioFile?: AudioFileAsset }
export interface Tempo { tick: number; bpm: number }
export interface TimeSignature { tick: number; numerator: number; denominator: number; metronome?: number; thirtyseconds?: number }
/** PPQ and all stored musical positions, offsets and spans use integer MIDI ticks. */
export interface Project {
  arrangementTrackGroups?: { id: string; name: string; collapsed: boolean; trackIds: string[] }[];
  format: 'nbsx'; version: 2; id: string; name: string; author: string; description: string;
  createdAt: string; modifiedAt: string; ppq: number;
  tempos: Tempo[]; timeSignatures: TimeSignature[];
  tracks: Track[]; patterns: Pattern[]; regions: Region[];
  /** Musical locators saved with the project; enabling playback is a transport action. */
  cycle?: { start: number; end: number; enabled: boolean };
  markers?: Marker[];
  sections?: Section[];
  audioClips?: AudioClip[];
  chordTrack?: import('./chord-track').ChordTrackGroup[];
  instruments: Instrument[]; assets: Asset[];
  drumPresets?: DrumPreset[];
  audioWorkspace?: import('./audio-assist').AudioWorkspace;
  audio: { previewBackend?: BackendId; profileId: string; sampleRate: number; masterGain: number; directional: boolean; mode: 'vanilla' | 'studio'; previewEngine?: 'native' | 'web' };
  reference?: { assetId: string; startTick: number; gain: number };
  provenance?: { kind: 'midi' | 'nbs' | 'flp'; filename: string; metadata: Record<string, unknown> };
  midi?: { schema: 1; format: 0 | 1; sourceAssetId: string; sourceTrackNames?: string[]; conductor: StoredMidiEvent[] };
}
export interface FlatNote extends Note {
  trackId: string; regionId: string; patternId: string; absoluteTick: number; gain: number; effectivePan: number; effectiveInstrument: InstrumentId;
  delaySource?: { noteId: string; occurrenceTick: number; tap: number; factor: number; independentPan?: number };
  drumSource?: { noteId: string; occurrenceTick: number; offsetBeats: number; triggerTick: number };
}
export interface Diagnostic { severity: 'info' | 'warning' | 'error'; code: string; message: string; noteId?: string }
export type ShortcutPreset = 'fl' | 'logic' | 'nbs';
export interface Preferences { preset: ShortcutPreset; snap: number; noteLength: number; shortcuts: Record<string, string>; showMixer: boolean; metronome?: boolean; showLibrary: boolean; showInspector: boolean; appearance: 'classic' | 'liquid-glass'; glassQuality?: 'auto' | 'solid' }
export interface AudioProfile {
  id: string; name: string; versions: string; backend: string;
  status: 'unverified' | 'code-reviewed' | 'partially-measured' | 'game-measured';
  attenuationDistance: number; noteBlockVolume: number; voiceWarning: number;
  source: string;
  measurementSummary?: string;
}
export interface SampleLibrary {
  root: string; version: string; profileId: string; nativeLibrary?: string; nativeDecoder?: string;
  instanceVersion?: string; assetIndex?: string; clientSha1?: string; resourceIndexSha1?: string; warnings?: string[];
  decoderKind?: 'stb' | 'jorbis' | 'legacy-jorbis' | 'unknown';
  attenuationModel?: 'openal-linear' | 'paulscode-linear';
  javaDecoder?: JavaDecoder;
  soundEvents?: Record<string, { event: string; path: string; volume: number; pitch: number; attenuationDistance: number }>;
  samples: Record<string, { name: string; bytes: Uint8Array; sha1: string }>;
}
export interface RecentProject { path: string; openedAt: number }

export interface DesktopAPI {
  agent?: import('../agent/protocol').AgentDesktop;
  audioModelStatus?: () => Promise<import('./audio-assist').AudioModelStatus>;
  downloadAudioModel?: (request: { id: string; confirmed: true }) => Promise<import('./audio-assist').AudioModelStatus>;
  cancelAudioModel?: (id: string) => Promise<boolean>;
  resolveAudioAsset?: (file: AudioFileAsset) => Promise<string>;
  exportAudioRegions?: (request: import('./audio-region-export').AudioRegionExportRequest) => Promise<string[] | null>;
  relinkAudioAsset?: (file: AudioFileAsset) => Promise<boolean>;
  chooseAudioAssistInput?: (purpose?: 'arrangement') => Promise<import('./audio-assist').AudioAssistFileSelection | null>;
  openDroppedAudio?: (file: File) => Promise<import('./audio-assist').AudioAssistFileSelection | null>;
  startAudioAssist?: (request: import('./audio-assist').AudioAssistRequest) => Promise<import('./audio-assist').AudioAssistResult>;
  cancelAudioAssist?: (id: string) => Promise<boolean>;
  audioAssistStatus?: (mode?: 'split' | 'chords') => Promise<import('./audio-assist').AudioAssistStatus>;
  onAudioAssistProgress?: (callback: (progress: import('./audio-assist').AudioAssistProgress) => void) => () => void;
  recordDiagnostic?: (input: import('./diagnostics').DiagnosticInput, requestId?: string) => Promise<boolean>;
  exportDiagnostics?: () => Promise<import('./diagnostics').DiagnosticExportResult>;
  openLogsFolder?: () => Promise<boolean>;
  onDiagnosticRequest?: (callback: (requestId: string) => void) => () => void;
  openFile: (kind: 'project' | 'reference' | 'sample') => Promise<{ path: string; name: string; bytes: Uint8Array } | null>;
  enterWorkspace?: () => Promise<void>;
  copyCommunityNumber?: () => Promise<void>;
  copyAgentTarget?: (text: string) => Promise<void>;
  recentProjects?: {
    list(): Promise<RecentProject[]>;
    remember(path: string): Promise<RecentProject[]>;
    forget(path: string): Promise<RecentProject[]>;
    open(path: string): Promise<{ path: string; name: string; bytes: Uint8Array }>;
  };
  openDroppedProject?: (file: File) => Promise<{ path: string; name: string; bytes: Uint8Array } | null>;
  inspectFlpSamples: (sourcePath: string, samples: { id: number; path: string }[]) => Promise<Record<number, { sha256: string; path: string }>>;
  saveFile: (name: string, bytes: Uint8Array, path?: string) => Promise<string | null>;
  discoverMinecraft: () => Promise<{ root: string; versions: string[]; indexes: string[] }[]>;
  selectMinecraftRoot: () => Promise<{ root: string; versions: string[]; indexes: string[] } | null>;
  loadMinecraft: (root: string, index: string, version: string) => Promise<SampleLibrary>;
  autosave: (project: Uint8Array) => Promise<void>;
  recover: () => Promise<{ name: string; bytes: Uint8Array; projectId?: string } | null>;
  clearRecovery: (projectId?: string) => Promise<void>;
  onOpenFile: (callback: (file: { name: string; path: string; bytes: Uint8Array }) => void) => () => void;
  rendererReady: () => Promise<void>;
  renderNative: (request: NativeRenderRequest) => Promise<NativeRenderResult>;
  notifyDirty: (dirty: boolean) => Promise<void>;
  closeAfterSave: (quit?: boolean) => Promise<void>;
  onMenu: (callback: (command: string) => void) => () => void;
  platform: string;
}
export interface PcmSample { id: string; channels: number; sampleRate: number; data: Float32Array[] }
export interface JavaDecoder { executable: string; classpath: string[]; kind: 'jorbis' | 'legacy-jorbis' }
export type NativeHrtfPolicy = 'device-default' | 'enable-only-reset' | 'explicit-reset' | 'context-attributes' | 'first-profile';
export interface NativeHrtfDevice {
  name: string; directional: boolean; profile?: string; status: number; sampleRate: number;
  control: Exclude<NativeHrtfPolicy, 'first-profile'>; option: boolean; requestedProfile?: string;
  contextAttributes: number[]; resetAttributes?: number[]; resetSucceeded?: boolean; resetError?: number;
}
export interface NativeRenderRequest {
  nativeLibrary: string; nativeDecoder?: string; javaDecoder?: JavaDecoder; encodedSamples?: { id: string; bytes: Uint8Array }[]; sampleRate: number; directional: boolean;
  samples: PcmSample[]; duration: number;
  attenuationModel?: 'openal-linear' | 'paulscode-linear';
  listener?: { position: [number, number, number]; orientation: [number, number, number, number, number, number]; gain?: number };
  hrtf?: NativeHrtfPolicy;
  outputLimiter?: boolean;
  broadcast?: { listenerPosition: [number, number, number]; range: number };
  /** frame is authoritative at sampleRate; tick retains the musical origin for loop expansion. */
  events: { time: number; frame?: number; tick?: number; instrument: string; pitch: number; gain: number; x: number; y: number; z: number; maxDistance: number }[];
}
export interface NativeRenderResult { wav: Uint8Array; backend: string; directional?: boolean; hrtfProfile?: string; hrtfRequestedProfile?: string; hrtfStatus?: number; hrtfGameDevice?: NativeHrtfDevice; hrtfDefaultDevice?: NativeHrtfDevice; outputLimiter?: boolean; warnings: string[] }

declare global { interface Window { desktop?: DesktopAPI } }
