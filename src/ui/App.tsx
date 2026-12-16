import { arrangementTrackVisibility } from '../core/arrangement-track-visibility';
import { applyArrangementTrackAction, arrangementTrackStep, canArrangeGroup } from '../core/arrangement-track-groups';
import { AgentActivity } from './AgentActivity';
import { AgentPianoRoll } from './AgentPianoRoll';
import { useAgentActivity } from './use-agent-activity';
import { useAgentControl } from './use-agent-control';
import { CommandPalette } from './CommandPalette';
import { EditingGuide } from './EditingGuide';
import type { ShapeStart } from '../core/command-search';
import type { NoteRule } from '../core/note-filter';
import { AgentSettings } from './AgentSettings';
import { registry } from '../core/commands/registry';
import { ProjectSession } from '../core/session/session';
import { applyMixerTrack } from '../core/commands/domains/arrangement';
import { executeTrackDelete } from '../core/track-delete-command';
import { audioClipWithRange, audioSourceDuration, planAudioSplit, planAudioTrim, prepareAudioSplit, type AudioTrimEdge } from '../core/audio-region-edit';
import { appendAudioResult, appendStemResult, audioClipEnd, audioTrackParents, ARRANGEMENT_AUDIO_FORMATS, ARRANGEMENT_AUDIO_FORMAT_LABEL, AUDIO_DROP_MAX_BYTES, mergeAudioAssets } from '../core/audio-clips';
import { MAX_AUDIO_EXPORT_REGIONS, type AudioRegionExportRequest } from '../core/audio-region-export';
import { planAudioTempo, visibleFirstBeat, type AudioTempoAction } from '../core/audio-tempo';
import { CommunityDialog, ProjectHub } from './ProjectHub';
import { APP_NAME, APP_VERSION } from '../core/app-identity';
import { availableAppearance } from '../core/appearance';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { produce } from 'immer';
import { GridFour, Keyboard, MusicNotes, ArrowsOut, CaretDown, Circle, Copy, Cursor, DownloadSimple, Eraser, GearSix, Headphones, List, Metronome, Minus, PencilSimple, PianoKeys, Pause, Play, Plus, Record, Repeat, Scissors, SlidersHorizontal, SpeakerHigh, Stack, Stop, Warning, Waveform, X } from '@phosphor-icons/react';
import { AudioEngine, nativeRenderIssue, PROFILE_STATUS } from '../audio/engine';
import { loadBundledPreviewSamples, PREVIEW_SAMPLE_BANK } from '../audio/bundled-samples';
import { recordDiagnostic, audioDiagnosticSnapshot } from './diagnostics';
import { audioProfile, releaseIdentity } from '../audio/profiles';
import { hrtfOptionHint } from '../audio/context';
import { previewBackendForProject, type PlaybackMode } from '../audio/preview';
import { base64ToBytes, bytesToBase64, openNbsx, saveNbsx } from '../core/container';
import { exportMidi, importMidi, originalMidi } from '../core/midi';
import { exportNbs, importNbs, inspectNbsHeader, type NbsImportOptions } from '../core/nbs';
import { NbsGridDialog } from './NbsGridDialog';
import { nbsExportTiming, type NbsTempoPreset } from '../core/nbs-export-timing';
import { importFlp, prepareFlpImport, withFlpSampleChecks, type FlpChannelChoice, type FlpImportPlan } from '../core/flp-import';
import { noteMutePlan } from '../core/note-mute';
import { clamp, createDemo, createProject, flattenNotes, hasMutedNotes, renderNoteEvents, validateProject, newNote, newTrack, projectDiagnostics, projectEnd, uid } from '../core/project';
import { createTempoMap, tickToSeconds } from '../core/time';
import { createMeterMap, patternOrigin, patternPlayhead, patternTickAt } from '../core/meter';
import { playbackEndTick, waveformPeaks, type WaveformPeaks } from '../core/reference';
import { beginRecordedPress, finishRecordedPress, previewRecordingProject, recordingProjectsEqual, type RecordedPress } from '../core/recording';
import { createAuditionProject } from '../core/audition-project';
import { createNoteClipboard, planNotePaste, type NoteClipboard } from '../core/note-clipboard';
import { applyNoteEdit } from '../core/note-edit';
import { CommitRangeInput } from './CommitRangeInput';
import { createRegionClipboard, planRegionPaste, type RegionClipboard } from '../core/region-clipboard';
import { INSTRUMENTS, inNoteBlockRange, noteName } from '../core/instruments';
import { clearBuiltinSampleOverrides } from '../core/sample-overrides';
import { growEditedPattern, trimRegion } from '../core/editor-interaction';
import { MAX_PROJECT_TICK, inspectorBeatTicks, noteTimingError, regionLengthError } from '../core/inspector-timing';
import { canCopyNotes, canCutNotes, canPasteNotes, canEditSelectedNotes, changeSelectedNotes, moveSelectedNotes } from '../core/editor-commands';
import { normalizeEditorSelection, resolveEditorSelection, type EditorSelection } from '../core/editor-selection';
import { moveRegion } from '../core/region-transfer';
import { applyRegionGroupMove, deleteRegionGroup, duplicateRegionGroup, type RegionMove } from '../core/region-batch';
import { inspectRegionSplit, splitRegionGroup } from '../core/region-split';
import { filterTracks } from '../core/track-filter';
import { inspectTrackMove, moveTrackInView, trackDeleteScope, allocateTrackMidiChannel } from '../core/track-management';
import { commandForShortcut, displayShortcut, inspectShortcuts, isShortcutInput, isShortcutPreset, isTransportSpace, SHORTCUT_COMMANDS, shortcutForEvent, textEditingCommands } from '../core/shortcuts';
import type { Asset, AudioClip, DelayEffect, Diagnostic, Note, Pattern, Preferences, Project, Region, SampleLibrary, Track } from '../core/types';
import { Arrangement } from './Arrangement';
import type { ClipPlacement } from './ClipPlacementOutline';
import { pianoPasteBounds, type PianoEditAction, type PianoEditFeedback } from './piano-edit-feedback';
import type { Tool } from './PianoRoll';
import { projectMultiRoll, commitMultiRoll, focusRollSource } from '../core/multi-roll';
import { captureRollNotes, planRollPaste } from '../core/roll-clipboard';
import { PIANO_DEFAULT_ROW_HEIGHT } from './piano-view';
import { PianoZoomControls } from './PianoZoomControls';
import { MultiRollTarget } from './MultiRollTarget';
import { RollBatchControls } from './RollBatchControls';
import { changeNoteVelocities } from '../core/note-velocity';
import { MenuBar, type StudioMenu } from './MenuBar';
import { TimingEditor } from './TimingEditor';
import { TimeRangeEditor } from './TimeRangeEditor';
import { NoteFilterEditor } from './NoteFilterEditor';
import { NoteEvents } from './NoteEvents';
import { VoiceExtractEditor } from './VoiceExtractEditor';
import { RegionSourceEditor } from './RegionSourceEditor';
import { RegionJoinEditor } from './RegionJoinEditor';
import { RegionTransposeEditor } from './RegionTransposeEditor';
import { commitRegionTranspose, type RegionTransposePlan } from '../core/region-transpose';
import { PhraseAudition } from './PhraseAudition';
import { NoteRepeatEditor } from './NoteRepeatEditor';
import { commitNoteRepeat, type NoteRepeatPlan } from '../core/note-repeat';
import { RegionRepeatEditor } from './RegionRepeatEditor';
import { commitRegionRepeat, type RegionRepeatPlan } from '../core/region-repeat';
import { mutedRegionIds, setRegionMute } from '../core/region-mute';
import { commitRegionJoin, type RegionJoinPlan } from '../core/region-join';
import { commitRegionSourceEdit, type RegionSourceMode, type RegionSourcePlan } from '../core/region-source-edit';
import { commitVoiceExtraction, type ExtractedVoice, type VoicePlan } from '../core/voice-extract';
import { checkedSelection, filterOwners, filterOwnersEditable, noteScopeSource, planCycleSelection, selectPitchRows, type NoteScopeSource, type PitchRowMode } from '../core/note-filter';
import { NoteShapeEditor } from './NoteShapeEditor';
import type { ShapePlan } from '../core/note-shape';
import { commitTimeShape, type TimeShapePlan } from '../core/note-time-shape';
import { commitOutputShape } from '../core/note-shape-output';
import { commitSustain, type SustainPlan } from '../core/sustain-conversion';
import { commitStrum, type StrumPlan } from '../core/chord-strum';
import { commitScaleQuantize, type ScalePlan } from '../core/scale-quantize';
import { commitReleases, type ReleasePlan } from '../core/note-release';
import { commitArticulation, type ArticulationPlan } from '../core/note-articulation';
import { DrumStepEditor } from './DrumStepEditor';
import { commitDrumSteps, type DrumSource, type StepDraft } from '../core/drum-steps';
import type { TimePlan } from '../core/time-range-edit';
import { ResizableEditorPanels } from './ResizableEditorPanels';
import { TrackSearch } from './TrackSearch';
import { InstrumentBlock } from './InstrumentBlock';
import { ShortcutSettings } from './ShortcutSettings';
import { CommitNumberInput, flushActiveNumberInput } from './CommitNumberInput';
import { CommitTextInput, flushActiveTextInput } from './CommitTextInput';
import { Modal } from './Modal';
import type { CycleRange } from '../core/transport';
import { MIN_PLAYBACK_LOOP_SECONDS } from '../core/transport';
import { selectionLocators, type LocatorFit, type LocatorSelection } from '../core/selection-locators';
import { createAudioClipClipboard, planAudioClipPaste, inspectAudioClipSelection, deleteAudioClipGroup, type AudioClipClipboard } from '../core/audio-region-clipboard';
import { applySampleReplacement, inspectSampleReplacement, type SampleReplacementTarget } from '../core/sample-replacement';
import { DelayEditor } from './DelayEditor';
import { FishbonePreviewDialog } from './FishbonePreviewDialog';
import { FlpImportDialog } from './FlpImportDialog';
import { InstrumentLibrary } from './InstrumentLibrary';
import type { DrumRowTarget } from './DrumRowHeaders';
import { DrumPresetDialog } from './DrumPresetDialog';
import { AudioAssistDialog } from './AudioAssistDialog';
import { applyAudioWorkspace, projectUsesExternalAudio, validateAudioWorkspace, type AudioAssistFileSelection, type AudioAssistResult, type AudioWorkspace } from '../core/audio-assist';
import { STEM_SPLITTER_PRESET_IDS, type StemSplitterPreset, type StemSplitterSettings } from '../core/stem-splitter-presets';
import { applyGlobalChords, applyGlobalChordsToMidi, applyMidiRegionChords, applyRegionChords, deleteGlobalChord, editChordGroup, insertGlobalChord, midiRegionChords, regionChords, renameGlobalChord, type ChordGroupEdit, type ChordTrackPosition, type RegionChordAction } from '../core/chord-track';
import { analyzeMidiRegionChords } from '../core/midi-region-chords';
import { RegionChordDialog } from './RegionChordDialog';
import { gmDrumRows, gmPercussionName } from '../core/gm-percussion';
import { Mixer } from './Mixer';
import { TrackInstrumentFilter } from './TrackInstrumentFilter';
import { isCurrentExport, syncExportOwner, type ExportContext, type ExportOptions, type ExportOwner, type ExportTicket, type PreparedExport } from './export-context';

import { LiquidGlassAppearance } from './LiquidGlassAppearance';
import { LiquidGlassTheme } from './LiquidGlassTheme';

const defaults: Preferences = { appearance: 'classic', preset: 'fl', snap: 16, noteLength: 16, shortcuts: {}, showMixer: false, metronome: false, showLibrary: true, showInspector: true };
const projectEditModals = new Set(['timing', 'flp-import', 'drum-presets', 'audio-assist', 'region-chords', 'audio-import-options', 'sample-replace']);
const readPreferences = (): Preferences => { try { const saved = JSON.parse(localStorage.getItem('nbsx-preferences') ?? '{}'); return { ...defaults, ...saved, metronome: saved?.metronome === true, preset: isShortcutPreset(saved?.preset) ? saved.preset : 'fl', shortcuts: saved?.shortcuts && typeof saved.shortcuts === 'object' && !Array.isArray(saved.shortcuts) ? Object.fromEntries(Object.entries(saved.shortcuts).filter(([, value]) => typeof value === 'string')) : {}, appearance: availableAppearance(saved?.appearance) }; } catch { return defaults; } };
const shortcutPlatform = window.desktop?.platform ?? navigator.platform;
interface NoteCommandContext {
  project: Project; focus: 'piano' | 'arrangement'; track?: Track; region?: Region; pattern?: Pattern;
  selected: Note[]; selectedNotes: ReadonlySet<string>; meterMap: ReturnType<typeof createMeterMap>; sourceOrigin: number; editorDocumentKey: number;
  current?: () => boolean;
}
function IconButton({ label, children, active, onClick, className = '', disabled, transportOnly }: { label: string; children: React.ReactNode; active?: boolean; onClick: () => void; className?: string; disabled?: boolean; transportOnly?: boolean }) {
  return <button className={`icon-button ${active ? 'active' : ''} ${className}`} title={label} data-glass-tooltip={label} data-agent-transport-only={transportOnly ? '' : undefined} aria-label={label} aria-pressed={active} onClick={onClick} disabled={disabled}>{children}</button>;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="field"><span>{label}</span>{children}</label>; }
// Let Chromium dismiss the open picker before dialog Escape/Tab handlers run.
function handlePickerKeyCapture(event: React.KeyboardEvent) {
  if ((event.key === 'Escape' || event.key === 'Tab') && event.target instanceof Element
    && event.target.closest('select')?.matches(':open')) event.stopPropagation();
}

function download(name: string, bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)])); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function App({ startAtProjectHub = false }: { startAtProjectHub?: boolean } = {}) {
  const [showHub, setShowHub] = useState(startAtProjectHub);
  useEffect(() => { if (!showHub) void window.desktop?.enterWorkspace?.(); }, [showHub]);
  const [hasWorkspace, setHasWorkspace] = useState(!startAtProjectHub);
  const [hubError, setHubError] = useState('');
  const hubVisible = useRef(showHub); hubVisible.current = showHub;
  function openFailure(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    setMessage(detail);
    if (hubVisible.current) setHubError(detail);
  }
  function rememberProject(path?: string) {
    if (path) void window.desktop?.recentProjects?.remember(path).catch(() => setMessage('工程已就绪，最近工程记录未能保存。'));
  }
  function showProjectHub() {
    if (!finishNumberDraft()) return;
    finishHeld.current(); stop(); setHubError(''); setShowHub(true);
  }
  const studioRoot = useRef<HTMLDivElement>(null);
  const [session] = useState(() => new ProjectSession(startAtProjectHub ? createProject() : createDemo()));
  const project = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const projectRef = useMemo(() => ({ get current() { return session.project; } }), [session]);
  // Recording can add notes while an unchanged inspector field has a draft.
  // Other edits and history navigation invalidate its captured callbacks.
  const numberEditOwner = useRef({ project, generation: 0 });
  const noteRangePreview = useRef<{ token: object; owner: object; base: Project; project: Project } | undefined>(undefined);
  const savedSnapshot = useRef<Project | undefined>(project);
  const { history, future, revision } = session;
  const [dirty, setDirty] = useState(false), [filePath, setFilePath] = useState<string>();
  const numberDrafts = useRef(new Set<string>()), [hasNumberDraft, setHasNumberDraft] = useState(false);
  const [hasHeldRecording, setHasHeldRecording] = useState(false);
  const unsaved = dirty || hasNumberDraft || hasHeldRecording;
  const [preferences, setPreferences] = useState<Preferences>(readPreferences);
  const [selectedRegion, setSelectedRegion] = useState(project.regions[0]?.id ?? ''), [selectedNotes, setSelectedNotes] = useState(new Set<string>());
  const [selectedRegions, setSelectedRegions] = useState(() => new Set(project.regions[0] ? [project.regions[0].id] : []));
  const selectedRegionsRef = useRef(selectedRegions); selectedRegionsRef.current = selectedRegions;
  const [selectedAudioClips, setSelectedAudioClips] = useState(new Set<string>());
  const selectedAudioClipsRef = useRef(selectedAudioClips); selectedAudioClipsRef.current = selectedAudioClips;
  const [primaryAudioClip, setPrimaryAudioClip] = useState('');
  const [selectedTrack, setSelectedTrack] = useState(project.regions[0]?.trackId ?? project.tracks[0]?.id ?? '');
  const [instrumentFilter, setInstrumentFilter] = useState('');
  const instrumentFilterRef = useRef(instrumentFilter); instrumentFilterRef.current = instrumentFilter;
  const [focus, setFocus] = useState<'piano' | 'arrangement'>('piano'), [tool, setTool] = useState<Tool>('draw');
  const [zoom, setZoom] = useState(72), [arrangementZoom, setArrangementZoom] = useState(34);
  const [pianoRowHeight, setPianoRowHeight] = useState(PIANO_DEFAULT_ROW_HEIGHT);
  const [editorDocumentKey, setEditorDocumentKey] = useState(0);
  const clipPlacement = useRef<ClipPlacement | null>(null);
  const pianoFeedback = useRef<PianoEditFeedback | undefined>(undefined);
  const editFeedback = pianoFeedback.current;
  useEffect(() => {
    if (pianoFeedback.current === editFeedback) pianoFeedback.current = undefined;
  }, [editFeedback]);
  function reportPianoEdit(patternId: string, regionId: string, action: PianoEditAction) {
    const committed = projectRef.current;
    const source = committed.patterns.find(item => item.id === patternId);
    if (source) pianoFeedback.current = { notes: source.notes, viewKey: `${editorDocumentKey}:${committed.id}:${regionId}`, action };
  }
  const [pianoViewRequest, setPianoViewRequest] = useState<{ id: number; mode: 'all' | 'selection' }>();
  const [playhead, setPlayhead] = useState(0), positionRef = useRef(0), [playing, setPlaying] = useState(false), [loop, setLoop] = useState(false);
  const cycleRange = useMemo<CycleRange | undefined>(() => project.cycle ? { start: project.cycle.start, end: project.cycle.end } : undefined, [project.cycle]);
  const cycleEnabled = !!project.cycle?.enabled;
  const seekGeneration = useRef(0);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('realtime');
  const playbackModeRef = useRef(playbackMode); playbackModeRef.current = playbackMode;
  const [recording, setRecording] = useState(false), recordingRef = useRef(recording); recordingRef.current = recording;
  const [keyboardEnabled, setKeyboardEnabled] = useState(false);
  const [message, setMessage] = useState('');
  const [modal, updateModal] = useState<'settings' | 'export' | 'help' | 'recovery' | 'timing' | 'range-edit' | 'drum-steps' | 'audition-phrase' | 'note-shape' | 'note-filter' | 'note-events' | 'extract-voice' | 'unlink-source' | 'expand-loop' | 'join-regions' | 'repeat-regions' | 'repeat-notes' | 'transpose-regions' | 'nbs-grid' | 'flp-import' | 'drum-presets' | 'audio-assist' | 'region-chords' | 'audio-import-options' | 'unsaved' | 'sample-replace' | 'commands' | 'search-track' | 'community' | 'fishbone-preview' | null>(null);
  const modalRef = useRef(modal);
  const [commandExample,setCommandExample]=useState('');
  const [shapeStart,setShapeStart]=useState<ShapeStart>();
  const [filterStart,setFilterStart]=useState<NoteRule['kind']>();
  const [trackJump,setTrackJump]=useState<{id:string}>();
  const setModal = useCallback((value: typeof modal | ((current: typeof modal) => typeof modal)) => {
    const next = typeof value === 'function' ? value(modalRef.current) : value;
    modalRef.current = next;
    updateModal(next);
  }, []);
  const nbsFileInput=useRef<HTMLInputElement>(null), nbsTicket=useRef(0);
  const [nbsImport,setNbsImport]=useState<{
    file:{name:string;path?:string;bytes:Uint8Array}; header:ReturnType<typeof inspectNbsHeader>;
    project:Project; revision:number; token:number;
  }>();
  const [drumEditor, setDrumEditor] = useState<{trackId:string; target?:DrumRowTarget}>();
  const drumPresetTrackId = drumEditor?.trackId;
  const drumPreview = useRef(0);
  const audioAssistRevision = useRef(0);
  const replacementPrompt = useRef<{ snapshot: Project; previousModal: typeof modal; resolve: (result: boolean) => void } | undefined>(undefined);
  const [replacementSaving, setReplacementSaving] = useState(false);
  const [replacementError, setReplacementError] = useState('');
  const lastSaveError = useRef('');
  const replacementSavingRef = useRef(false);
  const [sampleReplacement, setSampleReplacement] = useState<SampleReplacementTarget>();
  const [sampleReplacing, setSampleReplacing] = useState(false);
  const flpOpenTicket = useRef(0);
  const flpCommitTicket = useRef<number | undefined>(undefined);
  const [flpImport, setFlpImport] = useState<{ plan: FlpImportPlan; path?: string; ticket: number; owner: { project: Project; generation: number; revision: number } }>();
  const [settingsTab, setSettingsTab] = useState<'audio' | 'keys' | 'project' | 'appearance' | 'agent'>('audio');
  const [library, setLibrary] = useState<SampleLibrary>(), [roots, setRoots] = useState<{ root: string; versions: string[]; indexes: string[] }[]>([]);
  const [, setPreviewSampleCount] = useState(0), previewSamplesReady = useRef<Promise<number> | undefined>(undefined);
  const [resourceRoot, setResourceRoot] = useState(''), [resourceIndex, setResourceIndex] = useState(''), [resourceVersion, setResourceVersion] = useState('');
  const [loadingResources, setLoadingResources] = useState(false), [portable, setPortable] = useState(true), [busy, setBusy] = useState(false);
  const [importDiagnostics, setImportDiagnostics] = useState<Diagnostic[]>([]);
  const [exportFormat, setExportFormat] = useState<'nbs' | 'mid' | 'wav'>('nbs'), [nbsVersion, setNbsVersion] = useState<4 | 5 | 6>(5), [nbsTempoPreset, setNbsTempoPreset] = useState<NbsTempoPreset>('bpm-7.5'), [nativeAudio, setNativeAudio] = useState(false);
  const [nbsEchoLayers, setNbsEchoLayers] = useState(false);
  const [prepared, setPrepared] = useState<PreparedExport>();
  const [exportError, setExportError] = useState<{ ticket: ExportTicket; message: string }>();
  const nativeIssue = window.desktop ? nativeRenderIssue(project, library) : '原生混音仅在桌面版可用。';
  const exportContext: ExportContext = { documentKey: editorDocumentKey, project, format: exportFormat, nbsVersion, nbsTempoPreset, nbsEchoLayers, nativeAudio: nativeAudio && !nativeIssue, library, open: modal === 'export' };
  const exportOwner = useRef<ExportOwner>({ context: exportContext, generation: 0 }), exportRunning = useRef(false), exportSaving = useRef(false);
  syncExportOwner(exportOwner.current, exportContext);
  const currentPrepared = prepared && isCurrentExport(exportOwner.current, prepared) ? prepared : undefined;
  const currentExportError = exportError && isCurrentExport(exportOwner.current, exportError.ticket) ? exportError.message : undefined;
  const exportIssues = currentPrepared?.diagnostics.filter(item => item.severity === 'warning') ?? [];
  let nbsTiming: ReturnType<typeof nbsExportTiming> | undefined, nbsTimingIssue: string | undefined;
  try { nbsTiming = nbsExportTiming(project, nbsTempoPreset); } catch (error) { nbsTimingIssue = error instanceof Error ? error.message : String(error); }
  const [recovery, setRecovery] = useState<{ name: string; bytes: Uint8Array; projectId?: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null), referenceInput = useRef<HTMLInputElement>(null);
  const engine = useRef(new AudioEngine()).current, clipboard = useRef<NoteClipboard | undefined>(undefined), keysHeld = useRef(new Map<string, RecordedPress>());
  const signalLogged = useRef(false);
  const regionClipboard = useRef<RegionClipboard | undefined>(undefined), lastClipboardKind = useRef<'notes' | 'regions' | 'audio' | undefined>(undefined);
  const audioClipboard = useRef<AudioClipClipboard | undefined>(undefined);
  const [, setClipboardRevision] = useState(0);
  const clipboardTarget = { documentKey: editorDocumentKey, focus, trackId: selectedTrack, regionId: selectedRegion, regions: selectedRegions, notes: selectedNotes, filter: instrumentFilter, audioClips: selectedAudioClips, primaryAudioClip };
  const liveClipboardTarget = useRef<typeof clipboardTarget | undefined>(clipboardTarget); liveClipboardTarget.current = clipboardTarget;
  const [audioPeaks,setAudioPeaks]=useState<Record<string,WaveformPeaks>>({});
  const [audioTaskMode, setAudioTaskMode] = useState<'split' | 'chords'>('chords');
  const [audioTarget, setAudioTarget] = useState<{ clip: AudioClip; projectId: string; mode: 'split' | 'chords'; preset?: StemSplitterPreset }>();
  const stemSelections = useRef(new Map<string, StemSplitterSettings>());
  const exportingAudioRegions = useRef(false);
  const [showChordTrack, setShowChordTrack] = useState(false);
  const [chordSelection, setChordSelection] = useState<{ documentKey: number; position: ChordTrackPosition }>();
  const selectedGlobalChord = showChordTrack && chordSelection?.documentKey === editorDocumentKey
    && project.chordTrack?.find(group => group.start === chordSelection.position.groupStart)?.chords.some(chord => chord.start === chordSelection.position.chordStart)
    ? chordSelection.position : undefined;
  const [chordEditTarget, setChordEditTarget] = useState<
    { id: string; kind: 'midi' | 'audio'; owner: Project } | { kind: 'track'; owner: Project; groupStart: number; chordStart: number }>();
  const audioTask = useRef<string | undefined>(undefined);
  const [audioImport, setAudioImport] = useState<{ id: string; name: string; message: string; kind: 'import' | 'chords' | 'tempo' }>();
  const audioImportGeneration = useRef(0);
  const audioPickerOpen = useRef(false);
  const [audioDropOptions,setAudioDropOptions]=useState<{files:File[];tick:number;trackId?:string;revision:number}>();
  const [referencePreview, setReferencePreview] = useState<{ data: string; peaks: WaveformPeaks }>();
  const finishHeld = useRef<(keys?: string[]) => void>(() => {});
  const renderCache = useRef<{ key: string; wav: Uint8Array; audioHint?: string; loopStart?: number; loopEnd?: number } | undefined>(undefined);
  const auditionCache = useRef(new Map<string, Uint8Array>()), stopEpoch = useRef(0);
  const [meters, setMeters] = useState<Record<string, number>>({});
  const [stereoMeters, setStereoMeters] = useState<[number,number]>([0,0]);
  const [masterMeter, setMasterMeter] = useState(0);
  const [mixerMeterScope, setMixerMeterScope] = useState<'tracks' | 'master'>('tracks');
  const commands = useRef<Record<string, () => void>>({});
  const arrangementVisibility = useMemo(()=>arrangementTrackVisibility(project,instrumentFilter),
    [project.tracks,project.arrangementTrackGroups,instrumentFilter]);
  const overview = useMemo(() => projectMultiRoll(project, selectedRegions, selectedRegion, arrangementVisibility.visible),
    [project, selectedRegions, selectedRegion, arrangementVisibility]);
  const [rollFocus,setRollFocus] = useState<{
    regions:ReadonlySet<string>; primary:string; previous:string; document:number; filter:string;
  }>();
  // A new arrangement selection (even of the same IDs) invalidates the
  // temporary lens. Never revive it after changing documents or filters.
  const requested = rollFocus && rollFocus.regions === selectedRegions && rollFocus.primary === selectedRegion &&
    rollFocus.document === editorDocumentKey && rollFocus.filter === instrumentFilter;
  const focusedRoll = useMemo(() => requested && overview && !overview.problem ? focusRollSource(overview) : undefined,
    [requested,overview]);
  const isolated = useMemo(() => {
    if (!focusedRoll) return false;
    // Crossing a history boundary can restore selections from several
    // sources. Return to the full roll rather than hiding an editable note.
    // A draft being drawn has no occurrence yet and is not a hidden source.
    for (const id of selectedNotes) if (overview?.byId.has(id) && !focusedRoll.byId.has(id)) return false;
    return true;
  },[overview,focusedRoll,selectedNotes]);
  const multi = isolated ? focusedRoll : overview;
  useLayoutEffect(() => { if (rollFocus && !isolated) setRollFocus(undefined); },[isolated,rollFocus]);
  // Multi-roll IDs refer to occurrences, not primary-pattern notes. Never
  // search the source inspector for them or rebuild a large ID set on every
  // playhead, menu or fit-to-selection render.
  const { region, track, pattern, notes: selected } = useMemo(() => resolveEditorSelection(project,
    { trackId: selectedTrack, regionId: selectedRegion, noteIds: multi ? [] : [...selectedNotes], focus }),
    [project, selectedTrack, selectedRegion, selectedNotes, focus, multi]);
  const firstNote = selected[0];
  const rollPattern = multi?.pattern ?? pattern;
  const rollTrack = multi ? {...multi.primary.track, locked: !!multi.problem || multi.sources.every(s => s.locked)} : track;
  const rollOrigin = multi ? 0 : pattern && region ? patternOrigin(region, pattern) : 0;
  const filterHistory = useRef<{ revision:number; regions:ReadonlySet<string>; primary:string; filter:string;
    before:ReadonlySet<string>; after:ReadonlySet<string> } | undefined>(undefined);
  const filteredNotes=useRef<{ids:ReadonlySet<string>; owners:ReadonlyMap<string,Region>} | undefined>(undefined);
  useLayoutEffect(()=>{
    const guard=filteredNotes.current;
    if (!guard) return;
    if (guard.ids!==selectedNotes) {
      filteredNotes.current=undefined;
      filterHistory.current=undefined;
    } else if (!filterOwnersEditable(project,arrangementVisibility.editable,guard.owners)) {
      filteredNotes.current=undefined;
      filterHistory.current=undefined;
      setSelectedNotes(new Set());
      setMessage('筛选来源已变更、锁定或隐藏，已取消音符选区');
    }
  },[selectedNotes,project.regions,arrangementVisibility]);
  const savedFilter = filterHistory.current;
  const restoreFilter = savedFilter && savedFilter.revision === revision && savedFilter.after === selectedNotes &&
    savedFilter.regions === selectedRegions && savedFilter.primary === selectedRegion && savedFilter.filter === instrumentFilter
    ? savedFilter.before : undefined;
  const editAliases = useRef(new Map<string,string>());
  function selectRollNotes(ids: Set<string>) {
    if (!multi) { setSelectedNotes(ids); return; }
    const next = new Set<string>();
    for (const id of ids) {
      const mapped = editAliases.current.get(id) ?? id;
      if (!multi.byId.get(mapped)?.source.locked) next.add(mapped);
    }
    setSelectedNotes(next);
  }
  const canEditSelection = focus === 'piano' && canEditSelectedNotes(rollTrack, rollPattern, selectedNotes);
  // Leaving a clip's visible lane clears only the arrangement's stale selection.
  // Do not replace a hidden clip with an arbitrary visible neighbor, or clear
  // an intentionally selected set of piano-roll notes while that panel is active.
  useLayoutEffect(()=>{
    if(focus!=='arrangement')return;
    const visible=arrangementVisibility.visible;
    const validRegions=project.regions.filter(r=>visible.has(r.trackId)&&selectedRegionsRef.current.has(r.id));
    if(validRegions.length!==selectedRegionsRef.current.size || selectedRegion&&!validRegions.some(r=>r.id===selectedRegion)){
      const ids=new Set(validRegions.map(r=>r.id));
      const primary=validRegions.find(r=>r.id===selectedRegion)??validRegions[0];
      selectedRegionsRef.current=ids;setSelectedRegions(ids);
      setSelectedRegion(primary?.id??'');
      if(primary&&primary.trackId!==selectedTrack)setSelectedTrack(primary.trackId);
      setSelectedNotes(new Set());
    }
    const validAudio=(project.audioClips??[]).filter(c=>visible.has(c.trackId)&&selectedAudioClipsRef.current.has(c.id));
    if(validAudio.length!==selectedAudioClipsRef.current.size || primaryAudioClip&&!validAudio.some(c=>c.id===primaryAudioClip)){
      const ids=new Set(validAudio.map(c=>c.id));
      const primary=validAudio.find(c=>c.id===primaryAudioClip)??validAudio[0];
      selectedAudioClipsRef.current=ids;setSelectedAudioClips(ids);setPrimaryAudioClip(primary?.id??'');
      if(primary&&primary.trackId!==selectedTrack)setSelectedTrack(primary.trackId);
    }
  },[focus,arrangementVisibility,project.regions,project.audioClips,selectedTrack,selectedRegion,selectedRegions,primaryAudioClip,selectedAudioClips]);
  const regionGroupIssue = useMemo(() => regionGroupProblem(project, selectedRegions, instrumentFilter), [project, selectedRegions, instrumentFilter]);
  const trackManagement = useMemo(() => trackControlState(project, selectedTrack, instrumentFilter), [project.tracks, project.regions, project.audioClips, selectedTrack, instrumentFilter]);
  const selectedRegionGeometry = useMemo(() => project.regions.filter(item => selectedRegions.has(item.id)), [project.regions, selectedRegions]);
  const regionSplitIssue = useMemo(() => regionSplitProblem(project, selectedRegions, instrumentFilter, playhead, regionGroupIssue, selectedRegionGeometry), [project, selectedRegions, instrumentFilter, playhead, regionGroupIssue, selectedRegionGeometry]);
  const regionCopyIssue = useMemo(() => regionGroupProblem(project, selectedRegions, instrumentFilter, true), [project, selectedRegions, instrumentFilter]);
  const audioSelectionIssue = useMemo(() => {
    const visible = arrangementVisibility.visible;
    const inspected = inspectAudioClipSelection(project, selectedAudioClips, visible);
    return inspected.ok ? '' : inspected.reason;
  }, [project, selectedAudioClips, arrangementVisibility]);
  const audioCopyIssue = useMemo(() => {
    const inspected = inspectAudioClipSelection(project, selectedAudioClips, arrangementVisibility.visible, true);
    return inspected.ok ? '' : inspected.reason;
  }, [project, selectedAudioClips, arrangementVisibility]);
  const audioSplitIssue = useMemo(() => {
    if (!selectedAudioClips.size) return '';
    const plan = planAudioSplit(project, selectedAudioClips, playhead, arrangementVisibility.visible);
    return plan.ok ? '' : plan.reason;
  }, [project, selectedAudioClips, playhead, arrangementVisibility]);
  const regionPasteTargetIssue = track?.locked ? '目标轨道已锁定，请先解锁或选择其他轨道。' : instrumentFilter && track && track.instrumentId !== instrumentFilter ? '目标轨道被筛选隐藏，请先显示或选择可见轨道。' : '';
  const canPasteRegionSelection = (lastClipboardKind.current === 'regions' && !!regionClipboard.current?.regions.length && !regionPasteTargetIssue && track?.kind !== 'audio') || (lastClipboardKind.current === 'audio' && !!audioClipboard.current?.clips.length && audioClipboard.current.sourceProjectId === project.id && audioClipboard.current.documentKey === editorDocumentKey && track?.kind === 'audio' && !track.audioGroup && !track.locked);
  const hiddenRegionCount = useMemo(() => {
    const visible = arrangementVisibility.visible;
    return project.regions.filter(item => selectedRegions.has(item.id) && !visible.has(item.trackId)).length;
  }, [project.regions, selectedRegions, arrangementVisibility]);
  const visibleRegionIds = useMemo(() => {
    const visible = arrangementVisibility.editable;
    return new Set(project.regions.filter(item => visible.has(item.trackId)).map(item => item.id));
  }, [project.regions, arrangementVisibility]);
  const numberGeneration = numberEditOwner.current.generation;
  const numberContext = useMemo(() => JSON.stringify([editorDocumentKey, project.id, numberGeneration, region?.id, pattern?.id, [...selectedNotes].sort()]),
    [editorDocumentKey, project.id, numberGeneration, region?.id, pattern?.id, selectedNotes]);
  const liveNumberContext = useRef(numberContext); liveNumberContext.current = numberContext;
  const noteRangeContext = useMemo(() => JSON.stringify([editorDocumentKey, project.id, region?.id, pattern?.id, track?.id, [...selectedNotes].sort()]), [editorDocumentKey, project.id, region?.id, pattern?.id, track?.id, selectedNotes]);
  const delayContext = JSON.stringify([editorDocumentKey, project.id, track?.id, track?.delay]);
  const liveDelayContext = useRef(delayContext); liveDelayContext.current = delayContext;
  const diagnostics = useMemo(() => [...importDiagnostics, ...projectDiagnostics(project)], [project, importDiagnostics]);
  const warnings = diagnostics.filter(d => d.severity !== 'info');
  const flatCount = useMemo(() => { try { return flattenNotes(project).length; } catch { return undefined; } }, [project]);
  const instrument = project.instruments.find(i => i.id === track?.instrumentId);
  const activeDrumPreset = project.drumPresets?.find(preset => preset.id === track?.drumPresetId);
  const drumPresetReferences = activeDrumPreset ? project.tracks.filter(item => item.drumPresetId === activeDrumPreset.id).length : 0;
  const profile = audioProfile(project.audio.profileId);
  const meterMap = useMemo(() => createMeterMap(project), [project.ppq, project.timeSignatures]);
  const tempoMap = useMemo(() => createTempoMap(project), [project.ppq, project.tempos]);
  const activeTempo = tempoMap.at(playhead), activeMeter = meterMap.at(playhead);
  const sourceOrigin = pattern && region ? patternOrigin(region, pattern) : 0;
  const delayPreviewOrigin = Math.max(0, firstNote ? sourceOrigin + firstNote.tick : playhead);
  const delayPreviewBeats = firstNote ? firstNote.duration / project.ppq : 1;
  const delayPreviewDuration = {
    beats: delayPreviewBeats, seconds: tempoMap.seconds(delayPreviewOrigin + delayPreviewBeats * project.ppq) - tempoMap.seconds(delayPreviewOrigin),
    pan: Math.max(-1,Math.min(1,(track?.pan ?? 0)+(firstNote?.pan ?? 0))), selected: !!firstNote,
  };
  const setPrefs = (patch: Partial<Preferences>) => setPreferences(value => ({ ...value, ...patch, appearance: availableAppearance(patch.appearance ?? value.appearance) }));
  const selectionSnapshot = (value = projectRef.current) => normalizeEditorSelection(value, { trackId: selectedTrack, regionId: selectedRegion, regionIds: [...selectedRegionsRef.current], noteIds: multi ? [] : [...selectedNotes], ...(multi ? { multiNoteIds:[...selectedNotes] } : {}), focus, ...(selectedAudioClipsRef.current.size ? { audioClipIds: [...selectedAudioClipsRef.current], audioClipId: primaryAudioClip } : {}) });
  function restoreSelection(value: Project, saved: EditorSelection, history = false) {
    const selection = normalizeEditorSelection(value, saved);
    const ids = new Set(selection.regionIds ?? (selection.regionId ? [selection.regionId] : []));
    if (history && isolated && rollFocus && selection.focus === 'piano' && selection.regionId === rollFocus.primary &&
        ids.size === rollFocus.regions.size && [...ids].every(id => rollFocus.regions.has(id))) {
      setRollFocus({ ...rollFocus, regions:ids });
    }
    selectedRegionsRef.current = ids; setSelectedRegions(ids);
    const audioIds = new Set(selection.audioClipIds ?? []); selectedAudioClipsRef.current = audioIds; setSelectedAudioClips(audioIds); setPrimaryAudioClip(selection.audioClipId ?? '');
    setSelectedTrack(selection.trackId ?? ''); setSelectedRegion(selection.regionId ?? ''); setSelectedNotes(new Set(selection.multiNoteIds ?? selection.noteIds)); setFocus(selection.focus);
  }
  function toggleRollFocus(noteId?: string) {
    if (!overview || overview.problem || recordingRef.current || !finishNumberDraft() ||
        projectRef.current !== project || selectedRegionsRef.current !== selectedRegions) return;
    const source = isolated
      ? overview.sources.find(s => s.region.id === rollFocus?.previous)
      : noteId ? overview.byId.get(noteId)?.source : overview.primary;
    if (!source) return;
    // Keep arrangement membership and the audio selection intact. A new
    // identity invalidates pending edits addressed to the previous view.
    const ids = new Set(selectedRegions);
    selectedRegionsRef.current = ids;
    setSelectedRegions(ids); setSelectedRegion(source.region.id); setSelectedTrack(source.track.id);
    setRollFocus(isolated ? undefined : {
      regions:ids,primary:source.region.id,previous:selectedRegion,document:editorDocumentKey,filter:instrumentFilter,
    });
    setSelectedNotes(new Set(!isolated && noteId && !source.locked && !source.linked ? [noteId] : []));
    setFocus('piano');
    studioRoot.current?.querySelector<HTMLCanvasElement>('.piano-viewport canvas')?.focus({preventScroll:true});
    setMessage(isolated ? '已返回多片段，恢复原写入目标' :
      source.locked || source.linked ? '此片段已锁定或有关联副本，聚焦时仅预览' : '仅编辑当前片段 · Esc 返回多片段');
  }
  function selectRegion(value: Region) {
    const current = projectRef.current.regions.find(item => item.id === value.id); if (!current) return;
    const ids = selectedRegionsRef.current.has(current.id) ? new Set(selectedRegionsRef.current) : new Set([current.id]);
    selectedRegionsRef.current = ids; setSelectedRegions(ids);
    clearAudioSelection();
    setSelectedTrack(current.trackId); setSelectedRegion(current.id); setSelectedNotes(new Set());
  }
  function selectRegionGroup(ids: Set<string>, primaryId?: string) {
    clearAudioSelection();
    const selection = normalizeEditorSelection(projectRef.current, { trackId: selectedTrack, regionId: primaryId ?? selectedRegion, regionIds: [...ids], noteIds: [], focus: 'arrangement' });
    const next = new Set(selection.regionIds); selectedRegionsRef.current = next; setSelectedRegions(next);
    setSelectedTrack(selection.trackId ?? ''); setSelectedRegion(selection.regionId ?? ''); setSelectedNotes(new Set()); setFocus('arrangement');
  }
  function selectFoundTrack(source:Project, filter:string, id:string) {
    if (source!==projectRef.current || filter!==instrumentFilterRef.current || recordingRef.current ||
      !arrangementTrackVisibility(source,filter).visible.has(id))
      throw new Error('轨道或编辑范围已变化，请重新查找。');
    // Selecting a search result is navigation, not an implicit selection of
    // the first clip, a previous chord, or notes in an old editor.
    selectAudioClips(new Set()); setChordSelection(undefined);
    setSelectedTrack(id); setTrackJump({id}); setModal(null);
  }
  function selectTrack(value: Track) {
    clearAudioSelection();
    setSelectedTrack(value.id);
    const target = region?.trackId === value.id ? region : project.regions.find(r => r.trackId === value.id);
    const ids = new Set(target ? [target.id] : []); selectedRegionsRef.current = ids; setSelectedRegions(ids);
    setSelectedRegion(target?.id ?? ''); setSelectedNotes(new Set());
  }
  function selectAllInEditor() {
    if (focus === 'piano') { if (multi) selectRollNotes(new Set(multi.pattern.notes.map(note => note.id))); else setSelectedNotes(new Set(pattern?.notes.map(note => note.id))); return; }
    const current = projectRef.current, visible = arrangementTrackVisibility(current,instrumentFilterRef.current).editable;
    if (track?.kind === 'audio') { selectAudioClips(new Set(current.audioClips?.filter(clip => visible.has(clip.trackId)).map(clip => clip.id)), primaryAudioClip); return; }
    const ids = new Set(current.regions.filter(item => visible.has(item.trackId)).map(item => item.id));
    selectRegionGroup(ids, ids.has(selectedRegion) ? selectedRegion : undefined);
  }
  function clearAudioSelection() { const ids = new Set<string>(); selectedAudioClipsRef.current = ids; setSelectedAudioClips(ids); setPrimaryAudioClip(''); }
  function selectAudioClips(ids: Set<string>, primaryId?: string) {
    const value = projectRef.current, valid = new Set([...ids].filter(id => value.audioClips?.some(clip => clip.id === id)));
    const primary = value.audioClips?.find(clip => clip.id === (valid.has(primaryId ?? '') ? primaryId : valid.values().next().value));
    selectedAudioClipsRef.current = valid; setSelectedAudioClips(valid); setPrimaryAudioClip(primary?.id ?? '');
    const empty = new Set<string>(); selectedRegionsRef.current = empty; setSelectedRegions(empty); setSelectedRegion(''); setSelectedNotes(new Set());
    if (primary) setSelectedTrack(primary.trackId); setFocus('arrangement');
  }
  function commit(label: string, change: (p: Project) => void, preserveNumberDraft = false) {
    const previous = projectRef.current;
    const next = session.transact({label,origin:'user'},change,selectionSnapshot(previous));
    if (next === previous) return;
    const owner = numberEditOwner.current;
    numberEditOwner.current = { project: next, generation: owner.generation + (preserveNumberDraft && owner.project === previous ? 0 : 1) };
    setDirty(true);
  }
  function runEditCommand(cmd:string,args:unknown,label=registry.get(cmd).title){
    try {
      const result=session.batch([{cmd,args}],{origin:'user',label},selectionSnapshot(projectRef.current));
      if(result.diffSummary.changed){
        numberEditOwner.current={project:session.project,generation:numberEditOwner.current.generation+1};
        setDirty(true);
      }
      return result;
    }catch(error){setMessage(error instanceof Error?error.message:String(error));}
  }
  const changeTrack = (id: string, patch: Partial<Track>) => {
    if(patch.audioGroup)commit('折叠分轨组',p=>{const t=p.tracks.find(t=>t.id===id);if(t?.audioGroup)t.audioGroup.collapsed=patch.audioGroup!.collapsed;});
    else runEditCommand('track.update',{trackId:id,patch});
  };
  function changeMixerTrack(id: string, patch: Partial<Track>) {
    if (numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current) return;
    const target = projectRef.current.tracks.find(item => item.id === id);
    if (!target) return;
    try { commit('调整混音器轨道', p => applyMixerTrack(p.tracks.find(t => t.id === id)!, patch, true)); }
    catch { return; }
  }
  function changeMixerMaster(value: number) {
    if (numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current || !Number.isFinite(value) || value < 0 || value > 2) return;
    runEditCommand('project.setAudio',{masterGain:value},'调整总音量');
  }
  function updateRealtimeProject(value: Project) {
    const preview = noteRangePreview.current;
    try { engine.updateProject(preview && preview.base === value && preview.owner === numberEditOwner.current ? preview.project : value); }
    catch (error) { setMessage(`实时试听更新失败：${error instanceof Error ? error.message : String(error)}`); }
  }
  function previewMixerTrack(id: string, patch: Partial<Track> | undefined) {
    if (patch !== undefined) { engine.previewTrack(id, patch); return; }
    try { updateRealtimeProject(projectRef.current); }
    finally { engine.previewTrack(id, undefined); }
  }
  function previewMixerMaster(value: number | undefined) {
    if (value !== undefined) { engine.previewMaster(value); return; }
    try { updateRealtimeProject(projectRef.current); }
    finally { engine.previewMaster(undefined); }
  }
  function previewNoteRange(field: 'velocity' | 'pan') {
    const token = {}, owner = numberEditOwner.current;
    return (value: number | undefined) => {
      if (value === undefined) {
        if (noteRangePreview.current?.token !== token) return;
        noteRangePreview.current = undefined; updateRealtimeProject(projectRef.current); return;
      }
      if (!pattern || !region || !track || track.locked || !Number.isFinite(value) || value < (field === 'pan' ? -100 : 0) || value > 100
        || projectRef.current !== project || numberEditOwner.current !== owner || liveNumberContext.current !== numberContext) return;
      const preview = produce(project, next => {
        const source = next.patterns.find(item => item.id === pattern.id);
        if (source) source.notes = changeSelectedNotes(source.notes, selectedNotes, note => ({ ...note, [field]: value / 100 }));
      });
      noteRangePreview.current = { token, owner, base: project, project: preview }; updateRealtimeProject(project);
    };
  }
  function filterInstruments(value: string) {
    if (!finishNumberDraft()) return;
    instrumentFilterRef.current = value;
    setInstrumentFilter(value);
  }
  function selectMixerTrack(value: Track) {
    if (!finishNumberDraft()) return;
    const current = projectRef.current.tracks.find(item => item.id === value.id); if (!current) return;
    selectTrack(current); setFocus('arrangement');
  }
  const changeRegion = (id: string, patch: Partial<Region>) => {
    if (numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current) return;
    if (selectedRegionsRef.current.size > 1) { setMessage('仅单片段可编辑这些属性；请先单独选择一个片段。'); return; }
    const previous = projectRef.current, source = previous.regions.find(item => item.id === id), keys = Object.keys(patch);
    if (!source) return;
    if (keys.some(key => key === 'start' || key === 'trackId')) {
      // A captured pointer/selector cannot apply geometry to a newer document,
      // even if its UUID was reused or a recording preserved number generation.
      if (previous !== project || keys.some(key => key !== 'start' && key !== 'trackId')) return;
      commit('移动片段', p => { moveRegion(p, id, patch.trackId ?? source.trackId, patch.start ?? source.start); });
      if (projectRef.current !== previous) {
        const moved = projectRef.current.regions.find(item => item.id === id);
        if (moved && moved.trackId !== source.trackId) {
          clipPlacement.current = { project: projectRef.current, regions: [moved] };
          selectRegion(moved); setFocus('arrangement');
        }
      }
      return;
    }
    if (keys.some(key => !['length', 'offset', 'loop'].includes(key))
      || patch.length !== undefined && (!Number.isFinite(patch.length) || patch.length < 1 || patch.length > MAX_PROJECT_TICK)
      || patch.offset !== undefined && (!Number.isFinite(patch.offset) || patch.offset < 0 || patch.offset > MAX_PROJECT_TICK)
      || patch.loop !== undefined && typeof patch.loop !== 'boolean') return;
    commit('调整片段', p => { const r = p.regions.find(item => item.id === id); if (r && p.tracks.some(item => item.id === r.trackId && !item.locked)) Object.assign(r, patch); });
  };
  function trimCurrentRegion(id: string, edge: 'start' | 'end', tick: number) {
    const target = projectRef.current.regions.find(r => r.id === id);
    if (!target || !projectRef.current.tracks.some(t => t.id === target.trackId && !t.locked)) return;
    const ids = new Set([id]); selectedRegionsRef.current = ids; setSelectedRegions(ids);
    setSelectedTrack(target.trackId); setSelectedRegion(id);
    commit('调整片段播放范围', p => { trimRegion(p, id, edge, tick); }); setSelectedNotes(new Set());
  }
  function changeRegionGroup(changes: RegionMove[]) {
    if (!regionGroupEditable()) return;
    const previous = projectRef.current, ids = selectedRegionsRef.current;
    const changedIds = new Set(changes.map(item => item.id));
    const visible = arrangementTrackVisibility(previous,instrumentFilterRef.current).editable;
    if (changes.length !== ids.size || changedIds.size !== ids.size || [...ids].some(id => !changedIds.has(id)) || changes.some(item => !visible.has(item.trackId))) {
      setMessage('所选片段或目标轨道已更改，请重新拖动。'); return;
    }
    const originals = new Map(previous.regions.map(item => [item.id, item]));
    if (changes.every(item => { const region = originals.get(item.id); return region?.start === item.start && region.trackId === item.trackId; })) return;
    commit(ids.size > 1 ? '移动所选片段' : '移动片段', p => { applyRegionGroupMove(p, changes); });
    if (projectRef.current === previous) { setMessage('无法整体移动：目标无效、已锁定或超出工程范围。'); return; }
    if (changes.some(change => change.trackId !== originals.get(change.id)?.trackId)) {
      clipPlacement.current = { project: projectRef.current, regions: projectRef.current.regions.filter(region => ids.has(region.id)) };
    }
    const primary = projectRef.current.regions.find(item => item.id === selectedRegion && ids.has(item.id)) ?? projectRef.current.regions.find(item => ids.has(item.id));
    if (primary) selectRegion(primary); setFocus('arrangement');
  }
  function renameCurrentRegion(value: string) {
    if (!region || selectedRegionsRef.current.size !== 1 || !selectedRegionsRef.current.has(region.id)
      || numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current || projectRef.current !== project
      || !projectRef.current.tracks.some(item => item.id === region.trackId && !item.locked)) return;
    commit('重命名片段', p => { const occurrence=p.regions.find(item=>item.id===region.id); if(occurrence?.name!==undefined)occurrence.name=value; else {const current=p.patterns.find(item=>item.id===region.patternId);if(current)current.name=value;} });
  }
  function editNotes(label: string, change: (notes: Note[]) => Note[], context?: Pick<NoteCommandContext, 'pattern' | 'region' | 'track' | 'current'>): boolean {
    if (multi) {
      if (context || selectedRegionsRef.current !== selectedRegions || projectRef.current !== project
          || numberEditOwner.current.project !== project || numberEditOwner.current.generation !== numberGeneration) {
        setMessage('片段或编辑目标已变化，请重新选择。'); return false;
      }
      try {
        const candidate = produce(multi.pattern.notes, draft => change(draft));
        if (projectRef.current !== project || selectedRegionsRef.current !== selectedRegions) throw new Error('工程已更改。');
        let aliases = new Map<string,string>();
        commit(label, p => { aliases = commitMultiRoll(p, multi, candidate, selectedNotes); });
        editAliases.current = aliases;
        if (aliases.size) setSelectedNotes(previous => new Set([...previous].map(id => aliases.get(id) ?? id)));
        return true;
      } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); return false; }
    }
    const target = context ?? { pattern, region, track };
    if (!target.pattern || !target.region || !target.track || target.track.locked) return false;
    const snapshot = projectRef.current, owner = numberEditOwner.current;
    try {
      if (target.current ? !target.current() : snapshot !== project || owner.project !== snapshot || owner.generation !== numberGeneration) {
        setMessage('工程或选择已更改，请重新修改音符。'); return false;
      }
      const source = snapshot.patterns.find(item => item.id === target.pattern!.id);
      if (!source) throw new Error('要修改的音符源已失效。');
      // Isolate callback mutations before validating or committing the document.
      const notes = produce(source.notes, draft => change(draft));
      if (projectRef.current !== snapshot || numberEditOwner.current !== owner) throw new Error('工程已更改，请重新修改音符。');
      commit(label, p => {
        applyNoteEdit(p, { patternId: target.pattern!.id, regionId: target.region!.id, trackId: target.track!.id }, notes);
      });
      return true;
    } catch (error) { setMessage(`音符修改未应用：${error instanceof Error ? error.message : String(error)}`); return false; }
  }
  function updateNotes(patch: Partial<Note>, context?: Pick<NoteCommandContext, 'pattern' | 'region' | 'track' | 'current'>) { return editNotes('修改音符属性', notes => changeSelectedNotes(notes, selectedNotes, n => ({ ...n, ...patch })), context); }
  function setNumberPending(field: string, pending: boolean) {
    if (pending) numberDrafts.current.add(field); else numberDrafts.current.delete(field);
    setHasNumberDraft(numberDrafts.current.size > 0);
  }
  function commitNoteNumber(patch: Partial<Note>) {
    if (liveNumberContext.current !== numberContext || numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current) return;
    if (!pattern || !region || track?.locked) return;
    if (region && (patch.tick !== undefined || patch.duration !== undefined)) {
      const error = noteTimingError(projectRef.current, region.id, selectedNotes, patch);
      if (error) { setMessage(error); return false; }
    }
    const snapshot = projectRef.current, owner = numberEditOwner.current;
    const currentRegion = snapshot.regions.find(item => item.id === region.id);
    const currentPattern = snapshot.patterns.find(item => item.id === pattern.id);
    const currentTrack = snapshot.tracks.find(item => item.id === track?.id);
    const current = () => projectRef.current === snapshot && numberEditOwner.current === owner && liveNumberContext.current === numberContext;
    if (!updateNotes(patch, { region: currentRegion, pattern: currentPattern, track: currentTrack, current })) return false;
    setMessage('已更新音符属性。');
  }
  function commitRegionLength(value: number) {
    if (selectedRegionsRef.current.size !== 1 || !region || !selectedRegionsRef.current.has(region.id)) return;
    if (!region || liveNumberContext.current !== numberContext || numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current || projectRef.current.regions.find(item => item.id === region.id)?.length !== region.length) return;
    const length = Math.max(1, Math.round(project.ppq / 4), inspectorBeatTicks(value, project.ppq)), error = regionLengthError(projectRef.current, region.id, length);
    if (error) { setMessage(error); return false; }
    changeRegion(region.id, { length }); setMessage('已调整片段长度。');
  }
  function finishNumberDraft(): boolean {
    if (flushActiveTextInput() && flushActiveNumberInput() && !numberDrafts.current.size) return true;
    setMessage('属性输入尚未完成或超出范围，请修正后再继续。'); return false;
  }
  function changeTrackDelay(value: DelayEffect) {
    if (!track || track.locked || liveDelayContext.current !== delayContext || numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current) return;
    runEditCommand('delay.set',{trackId:track.id,patch:value},'调整 Delay 效果');
  }
  function moveNoteSelection(tick: number, pitch = 0) {
    if (focus !== 'piano' || !canEditSelectedNotes(multi ? rollTrack : track, multi ? rollPattern : pattern, selectedNotes)) return;
    editNotes(pitch ? '移调' : '移动音符', notes => moveSelectedNotes(notes, selectedNotes, tick, pitch));
  }
  function nudgeNoteSelection(direction: number, beat = false) {
    const step = beat ? project.ppq : preferences.snap ? project.ppq * 4 / preferences.snap : 1;
    if (Number.isInteger(step) || step < 1) { moveNoteSelection(direction * Math.max(1, step)); return; }
    if (focus !== 'piano' || !canEditSelectedNotes(multi ? rollTrack : track, multi ? rollPattern : pattern, selectedNotes)) return;
    editNotes('移动音符', notes => {
      const first = notes.reduce((min, n) => selectedNotes.has(n.id) ? Math.min(min, n.tick) : min, Infinity);
      if (!Number.isFinite(first)) return notes;
      const index = Math.round(((multi ? rollOrigin : sourceOrigin) + first) / step);
      const delta = Math.round((index + direction) * step) - Math.round(index * step);
      return moveSelectedNotes(notes, selectedNotes, delta);
    });
  }
  function quantizeNoteSelection(strength = 100, swing = 50) {
    if (focus !== 'piano' || !canEditSelectedNotes(multi ? rollTrack : track, multi ? rollPattern : pattern, selectedNotes)) return;
    editNotes('量化音符', notes => changeSelectedNotes(notes, selectedNotes, n => ({ ...n, tick: Math.max(0, meterMap.quantize((multi ? rollOrigin : sourceOrigin) + n.tick, project.ppq * 4 / (preferences.snap || 16), strength, swing) - (multi ? rollOrigin : sourceOrigin)) })));
  }
  function stop() {
    if (engine.playing) recordDiagnostic({ level: 'info', event: 'audio.play.stopped' });
    finishHeld.current(); stopEpoch.current++; seekGeneration.current++; engine.stop(); setPlaying(false);
  }
  function seek(tick: number) {
    if (!Number.isFinite(tick)) return;
    finishHeld.current();
    const next = clamp(tick, 0, MAX_PROJECT_TICK), generation = ++seekGeneration.current;
    setPlayhead(next); positionRef.current = next;
    if (!engine.playing) { stopEpoch.current++; return; }
    void engine.seek(next).then(() => { if (generation === seekGeneration.current) setPlaying(engine.playing); }).catch(error => {
      if (generation === seekGeneration.current) { setPlaying(false); setMessage(`定位失败：${String(error)}`); }
    });
  }
  function changePlaybackMode(value: PlaybackMode) {
    if (value === playbackMode) return;
    stop(); setPlaybackMode(value);
  }
  async function ensurePreviewSamples() {
    if (!previewSamplesReady.current) {
      const pending = loadBundledPreviewSamples().then(samples => engine.setPreviewSamples(samples));
      previewSamplesReady.current = pending;
      try { const count = await pending; setPreviewSampleCount(count); recordDiagnostic({ level: 'info', event: 'audio.preview.ready', fields: { bankId: PREVIEW_SAMPLE_BANK.bankId, loadedSamples: count, expectedSamples: PREVIEW_SAMPLE_BANK.samples.length } }); return count; }
      catch (error) { if (previewSamplesReady.current === pending) previewSamplesReady.current = undefined; recordDiagnostic({ level: 'error', event: 'audio.preview.failed', fields: { error } }); throw error; }
    }
    return previewSamplesReady.current;
  }
  async function togglePlay(looping = loop, restart = false, cycleOverride?: CycleRange | null) {
    if (playing && !restart) { stop(); return; }
    if (busy) { stop(); setMessage('已取消启动试听，等待后台渲染结束。'); return; }
    setBusy(true);
    try {
      const epoch = stopEpoch.current, snapshot = projectRef.current;
      signalLogged.current = false;
      recordDiagnostic({ level: 'info', event: 'audio.play.request', fields: { ...audioDiagnosticSnapshot(snapshot, engine, playbackMode), fromTick: positionRef.current } });
      const reference = await engine.loadReference(snapshot);
      if (epoch !== stopEpoch.current || snapshot !== projectRef.current) return;
      let activeCycle = looping ? cycleOverride === undefined ? cycleEnabled ? cycleRange : undefined : cycleOverride ?? undefined : undefined;
      let cycleNotice = '';
      if(activeCycle && tempoMap.seconds(activeCycle.end)-tempoMap.seconds(activeCycle.start)<MIN_PLAYBACK_LOOP_SECONDS-1e-9){
        activeCycle=undefined;looping=false;setLoop(false);
        cycleNotice='已跳过不足 50 毫秒的局部循环，正常播放工程；请重新拖出循环范围。';
      }
      const end = playbackEndTick(snapshot, reference?.duration), from = activeCycle ? positionRef.current < activeCycle.start || positionRef.current >= activeCycle.end ? activeCycle.start : positionRef.current : positionRef.current >= end ? 0 : positionRef.current;
      const backend = previewBackendForProject(snapshot, library, !!window.desktop, playbackMode);
      if (backend.type === 'native' && window.desktop) {
        const library = backend.library;
        const key = `${snapshot.id}:${revision}:${library.nativeLibrary}:${looping && !activeCycle}`;
        let cached = renderCache.current;
        if (cached?.key !== key) {
          setBusy(true); setMessage('正在准备原生声音试听…');
          const request = await engine.nativeRequest(snapshot);
          const timing = createTempoMap(snapshot), period = timing.seconds(end);
          const warmup = Math.max(1, Math.ceil((request.duration - period) / period));
          const cycles = looping && !activeCycle ? warmup + 2 : 1;
          if (looping && !activeCycle) {
            const events = request.events;
            if (events.length * cycles > 2000000 || request.duration + (cycles - 1) * period > 1800) throw new Error('循环试听的 Delay 尾音展开量过大，请缩短尾音、增大回声间隔或关闭循环。');
            request.events = Array.from({ length: cycles }, (_, cycle) => events.map(e => ({ ...e, time: e.time + cycle * period,
              frame: e.tick === undefined ? Math.round((e.time + cycle * period) * request.sampleRate) : timing.frame(e.tick, request.sampleRate, { cycle, endTick: end }) }))).flat();
            request.duration += (cycles - 1) * period;
          }
          request.duration = Math.max(request.duration, looping && !activeCycle ? cycles * period : period);
          const result = await window.desktop.renderNative(request);
          const device = result.hrtfGameDevice ?? result.hrtfDefaultDevice;
          const actual = device?.directional ? '开启' : '关闭';
          const audioHint = !device ? undefined : result.hrtfGameDevice?.control === 'device-default' || !result.hrtfGameDevice ? `方向音频：沿用设备默认（${actual}）` : result.hrtfGameDevice.option !== device.directional ? `方向音频：设备设置覆盖为${actual}` : `方向音频：${actual}`;
          cached = { key, wav: result.wav, audioHint, ...(looping && !activeCycle ? { loopStart: warmup * period, loopEnd: (warmup + 1) * period } : {}) };
          renderCache.current = cached;
        }
        if (epoch !== stopEpoch.current || snapshot !== projectRef.current) return;
        if (!await engine.playRendered(snapshot, cached!.wav, from, cached!.loopStart, cached!.loopEnd, activeCycle)) return;
        if (epoch !== stopEpoch.current || snapshot !== projectRef.current) { engine.stop(); return; }
        setMixerMeterScope('master');
        setMessage(cycleNotice || `原生离线对照 · ${library.version} · ${PROFILE_STATUS[audioProfile(snapshot.audio.profileId).status]}${cached?.audioHint ? ` · ${cached.audioHint}` : ''}`);
      } else {
        await ensurePreviewSamples();
        if (epoch !== stopEpoch.current || snapshot !== projectRef.current) return;
        if (!await engine.play(snapshot, from, looping, activeCycle)) return;
        if (epoch !== stopEpoch.current || snapshot !== projectRef.current) { engine.stop(); return; }
        setMixerMeterScope('tracks'); setMessage(cycleNotice || '实时试听 · 编辑即时生效 · 空间效果为预览');
      }
      recordDiagnostic({ level: 'info', event: 'audio.play.started', fields: audioDiagnosticSnapshot(snapshot, engine, playbackMode) });
      setPlaying(true);
    }
    catch (error) { recordDiagnostic({ level: 'error', event: 'audio.play.failed', fields: { ...audioDiagnosticSnapshot(projectRef.current, engine, playbackMode), error } }); setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  function toggleLoop() {
    if (cycleEnabled) { toggleCycle(); return; }
    const resume = engine.playing, next = !loop;
    stop();
    setLoop(next);
    if (resume) void togglePlay(next, true, null);
  }
  function openRangeEdit() {
    if (recordingRef.current || !finishNumberDraft()) return;
    stop(); setModal('range-edit');
  }
  function commitRangeEdit(source: Project, plan: TimePlan, label: string) {
    if (recordingRef.current || !finishNumberDraft() || projectRef.current !== source) {
      setModal(null); setMessage('工程已变化，请重新选择区段。'); return;
    }
    const visible = arrangementTrackVisibility(plan.project, instrumentFilterRef.current).editable;
    const inserted = new Set(plan.regionIds);
    const selected = plan.project.regions.filter(r => inserted.has(r.id) && visible.has(r.trackId));
    try { commit(label, draft => { Object.assign(draft, plan.project); }); }
    catch (error) { setModal(null); setMessage(error instanceof Error ? error.message : '区段未编排。'); return; }
    setChordSelection(undefined); setModal(null);
    selectRegionGroup(new Set(selected.map(item => item.id)), selected.find(r => r.trackId === selectedTrack)?.id ?? selected[0]?.id);
    seek(plan.target); setMessage(label + ' · 已同步全轨与速度、拍号 · 可一步撤销');
  }
  function clearCycle() {
    if (!projectRef.current.cycle || !finishNumberDraft()) return;
    if (runEditCommand('cycle.clear', {})) setMessage('已清除循环范围，恢复正常播放。');
  }
  function changeCycleRange(range: CycleRange) {
    if (!finishNumberDraft() || !Number.isFinite(range.start) || !Number.isFinite(range.end)) return;
    const start = clamp(Math.round(Math.min(range.start, range.end)), 0, MAX_PROJECT_TICK - 1), end = clamp(Math.round(Math.max(range.start, range.end)), start + 1, MAX_PROJECT_TICK);
    if(tempoMap.seconds(end)-tempoMap.seconds(start)<MIN_PLAYBACK_LOOP_SECONDS-1e-9){setMessage('循环范围不足 50 毫秒，请拖出更长的范围。');return;}
    const current=projectRef.current.cycle;
    if (!(current?.enabled && current.start===start && current.end===end) &&
        !runEditCommand('cycle.set',{start,end,enabled:true},'设置局部循环范围')) return;
    setLoop(true);
    setMessage(`局部循环 ${meterMap.format(start)} → ${meterMap.format(end)} · 点击编曲区的「清除循环」退出`);
  }
  function openPhraseAudition() {
    if (recordingRef.current || modalRef.current || !finishNumberDraft()) return;
    if (projectRef.current!==project || selectedRegionsRef.current!==selectedRegions ||
        selectedAudioClipsRef.current!==selectedAudioClips || instrumentFilterRef.current!==instrumentFilter) {
      setMessage('工程或选区已变化，请重新选择。'); return;
    }
    if (focus==='piano' ? !selectedNotes.size : !selectedRegions.size || selectedAudioClips.size) {
      setMessage('请单独选择要试听的 MIDI 片段或音符。');return;
    }
    stop();setModal('audition-phrase');
  }
  function setSelectionCycle(kind:LocatorSelection['kind'], fit:LocatorFit) {
    if (recordingRef.current || !finishNumberDraft()) return;
    if (projectRef.current!==project || selectedRegionsRef.current!==selectedRegions ||
        selectedAudioClipsRef.current!==selectedAudioClips || instrumentFilterRef.current!==instrumentFilter) {
      setMessage('工程或选区已变化，请重新选择。'); return;
    }
    try {
      const target:LocatorSelection=kind==='notes'
        ? {kind,primaryId:selectedRegion,ids:selectedNotes,roll:multi}
        : {kind,regions:selectedRegions,audio:selectedAudioClips};
      changeCycleRange(selectionLocators(project,target,fit,arrangementVisibility.visible));
    } catch (error) { setMessage(error instanceof Error ? error.message : '未设置循环。'); }
  }
  // The arrangement's existing toolbar is explicitly clip-based, even when
  // a piano roll happens to have a retained note selection.
  function cycleSelection() { setSelectionCycle('clips','exact'); }
  function toggleCycle() {
    if (!project.cycle) { cycleSelection(); return; }
    if (!finishNumberDraft()) return;
    const enabled = !project.cycle.enabled;
    runEditCommand('cycle.toggle', { enabled }, enabled ? '启用局部循环' : '关闭局部循环');
  }
  async function audition(midi: number, note?: Note, origin = note ? Math.max(0, sourceOrigin + note.tick) : positionRef.current, auditionTrack = track) {
    if (!track) return;
    try {
      const current = projectRef.current, currentTrack = current.tracks.find(item => item.id === auditionTrack?.id);
      if (!currentTrack) return;
      const id = note?.instrumentId ?? currentTrack.instrumentId;
      const backend = previewBackendForProject(current, library, !!window.desktop, playbackMode);
      if (backend.type === 'native' && window.desktop) {
        const library = backend.library;
        const epoch = stopEpoch.current;
        const preview = createAuditionProject(current, currentTrack, midi, note, origin, preferences.noteLength);
        const key = JSON.stringify([editorDocumentKey, current.id, library.nativeLibrary, id, current.instruments.find(item => item.id === id)?.assetId, midi, preview.ppq, preview.tempos, { ...preview.patterns[0].notes[0], id: undefined }, currentTrack.volume, currentTrack.pan, currentTrack.delay, currentTrack.drumPresetId, current.drumPresets, current.audio]);
        let wav = auditionCache.current.get(key);
        if (!wav) {
          const request = await engine.nativeRequest(preview);
          const result = await window.desktop.renderNative(request); wav = result.wav;
          auditionCache.current.set(key, wav); if (auditionCache.current.size > 32) auditionCache.current.delete(auditionCache.current.keys().next().value!);
        }
        if (epoch === stopEpoch.current) await engine.auditionRendered(wav);
      } else {
        const epoch = stopEpoch.current;
        await ensurePreviewSamples();
        if (epoch === stopEpoch.current && current === projectRef.current) await engine.auditionProject(createAuditionProject(current, currentTrack, midi, note, origin, preferences.noteLength));
      }
    }
    catch (error) { recordDiagnostic({ level: 'error', event: 'audio.audition.failed', fields: { error } }); setMessage(error instanceof Error ? error.message : String(error)); }
  }
  async function loadResources(root = resourceRoot, index = resourceIndex, version = resourceVersion, applyProfile = true) {
    if (!window.desktop || !root || !index) return;
    setLoadingResources(true);
    try {
      const loaded = await window.desktop.loadMinecraft(root, index, version);
      const count = await engine.setLibrary(loaded);
      if (applyProfile) commit('切换声音资源版本', p => { p.audio.profileId = loaded.profileId; clearBuiltinSampleOverrides(p.instruments); });
      await engine.loadProjectSamples(projectRef.current);
      setLibrary(loaded); setMessage(`已加载 Java ${loaded.version} · ${count} 个声音事件采样${loaded.warnings?.length ? ' · ' + loaded.warnings.join('；') : ' · 声音一致性待实测'}`);
      recordDiagnostic({ level: 'info', event: 'audio.resources.ready', fields: { source: 'local', profileId: loaded.profileId, loadedSamples: count } });
      renderCache.current = undefined; auditionCache.current.clear();
      setResourceRoot(root); setResourceIndex(index); setResourceVersion(version);
    } catch (error) { recordDiagnostic({ level: 'error', event: 'audio.resources.failed', fields: { error } }); setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setLoadingResources(false); }
  }
  async function discover(autoLoad = false, quiet = false) {
    if (!window.desktop) { setMessage('浏览器仅用于界面预览；请在桌面程序中查找本机游戏资源。'); return; }
    setLoadingResources(true);
    try {
      const found = await window.desktop.discoverMinecraft(); setRoots(found);
      if (found.length) {
        const requested = projectRef.current.audio.profileId.replace(/^java-/, ''), indexName = `${releaseIdentity(requested)?.assetIndex}.json`;
        const best = found.find(r => r.versions.includes(requested) && r.indexes.includes(indexName)) ?? found[0];
        const version = best.versions.find(v => v === requested) ?? best.versions[0];
        const index = best.indexes.find(i => i === indexName) ?? best.indexes[0];
        setResourceRoot(best.root); setResourceVersion(version); setResourceIndex(index);
        if (autoLoad && version === requested && index === indexName) await loadResources(best.root, index, version, false);
        else if (autoLoad) setMessage(`未找到 ${requested} 的完整资源。请在声音设置中选择客户端，或使用工程内嵌采样进行 Web 试听。`);
      } else if (!quiet) setMessage('没有找到完整的本机 Minecraft 资源；内置音色仍可直接试听。');
    } catch (error) { if (!quiet) setMessage(String(error)); }
    finally { setLoadingResources(false); }
  }
  function chooseResourceVersion(version: string, selectedRoot = roots.find(r => r.root === resourceRoot)) {
    setResourceVersion(version);
    const index = releaseIdentity(version)?.assetIndex;
    if (index && selectedRoot?.indexes.includes(`${index}.json`)) setResourceIndex(`${index}.json`);
    else if (!selectedRoot?.indexes.includes(resourceIndex)) setResourceIndex(selectedRoot?.indexes[0] ?? '');
  }
  async function selectResourceDirectory() {
    try {
      const root = await window.desktop?.selectMinecraftRoot(); if (!root) return;
      setRoots(previous => [...previous.filter(r => r.root !== root.root), root]); setResourceRoot(root.root);
      chooseResourceVersion(root.versions[0], root); setMessage('目录已选择，请加载对应客户端资源。');
    } catch (error) { setMessage(String(error)); }
  }
  function adopt(next: Project, filename?: string, path?: string, reports: Diagnostic[] = [], reason: 'open'|'new'|'recover' = filename ? 'open' : 'new') {
    recordDiagnostic({ level: 'info', event: 'project.opened', fields: { format: filename?.split('.').at(-1)?.toLowerCase() ?? 'nbsx', tracks: next.tracks.length, notes: next.patterns.reduce((sum, pattern) => sum + pattern.notes.length, 0) } });
    setShowHub(false); setHasWorkspace(true); setHubError('');
    liveClipboardTarget.current = undefined;
    instrumentFilterRef.current = '';
    setInstrumentFilter('');
    flpOpenTicket.current++; setFlpImport(undefined);
    nbsTicket.current++; setNbsImport(undefined);
    setModal(current => current === 'nbs-grid' || current === 'community' || current === 'flp-import' || current === 'drum-presets'
      || current === 'audio-assist' || current === 'audio-import-options' || current === 'region-chords' ? null : current);
    resetAudioTools();
    setEditorDocumentKey(value => value + 1); setPianoViewRequest(undefined);
    if (filename && /\.(?:mid|midi|nbs|flp)$/i.test(filename) && library) next.audio.profileId = library.profileId;
    stop(); numberEditOwner.current = { project: next, generation: numberEditOwner.current.generation + 1 };
    clearAudioSelection(); setLoop(!!next.cycle?.enabled);
    const ids = new Set(next.regions[0] ? [next.regions[0].id] : []); selectedRegionsRef.current = ids; setSelectedRegions(ids);
    session.replace(next, reason); savedSnapshot.current = next; setSelectedTrack(next.regions[0]?.trackId ?? next.tracks[0]?.id ?? ''); setSelectedRegion(next.regions[0]?.id ?? ''); setSelectedNotes(new Set()); seek(0);
    setDirty(false); setFilePath(filename?.toLowerCase().endsWith('.nbsx') ? path : undefined); setImportDiagnostics(reports);
    setMessage(`${filename ? '已打开 ' + filename : '新建工程'} · ${next.tracks.length} 条轨道`);
    void engine.loadProjectSamples(next).catch(error => setMessage(`工程采样加载失败：${String(error)}`));
    if (filename?.toLowerCase().endsWith('.nbsx') && window.desktop && library && next.audio.profileId !== library.profileId) {
      const version = next.audio.profileId.replace(/^java-/, ''), index = `${releaseIdentity(version)?.assetIndex}.json`;
      const matching = roots.find(r => r.versions.some(v => v === version || v.startsWith(`${version}-`)) && r.indexes.includes(index));
      const instance = matching?.versions.find(v => v === version) ?? matching?.versions.find(v => v.startsWith(`${version}-`));
      if (matching && instance) void loadResources(matching.root, index, instance, false);
      else setMessage(`已打开 ${filename} · 未找到目标 ${version} 的本机声音资源，请在设置中选择匹配版本。`);
    }
  }
  async function chooseNbsGrid(browserFile?: File) {
    if (recordingRef.current || modalRef.current || !finishNumberDraft()) return;
    if (!browserFile && !window.desktop) { nbsFileInput.current?.click(); return; }
    const project=projectRef.current, revision=session.revision;
    const token=++nbsTicket.current;
    try {
      const file=browserFile ? {name:browserFile.name,bytes:new Uint8Array(await browserFile.arrayBuffer()),path:undefined} :
        await window.desktop!.openFile('project');
      if (!file || token!==nbsTicket.current || modalRef.current) return;
      if (recordingRef.current || projectRef.current!==project || session.revision!==revision) {
        setMessage('当前工程已更改，请重新选择文件。'); return;
      }
      if (!/\.nbs$/i.test(file.name)) throw new Error('此入口仅用于 .nbs 文件，其它文件请用「打开 / 导入」。');
      const header=inspectNbsHeader(file.bytes);
      setNbsImport({file,header,project,revision,token});
      setModal('nbs-grid');
    } catch (error) { if (token===nbsTicket.current) openFailure(error); }
  }
  function closeNbsGrid() {
    nbsTicket.current++; setNbsImport(undefined);
    setModal(current=>current==='nbs-grid'?null:current);
  }
  function applyNbsGrid(options:NbsImportOptions) {
    const pending=nbsImport;
    if (!pending || modalRef.current!=='nbs-grid' || pending.token!==nbsTicket.current) return;
    closeNbsGrid();
    if (recordingRef.current || projectRef.current!==pending.project || session.revision!==pending.revision) {
      setMessage('当前工程已更改，请重新导入。'); return;
    }
    const {name,bytes,path}=pending.file;
    void openBytes(name,bytes,path,options);
  }
  async function openBytes(name: string, bytes: Uint8Array, path?: string, nbsOptions?:NbsImportOptions) {
    try {
      if (!finishNumberDraft()) return;
      if (/\.flp$/i.test(name)) { await beginFlpImport(name, bytes, path); return; }
      const ext = name.split('.').at(-1)?.toLowerCase();
      let candidate: Project, reports: Diagnostic[] = [];
      if (ext === 'nbsx') candidate = openNbsx(bytes, warning => reports.push(warning));
      else if (ext === 'mid' || ext === 'midi') { const result = importMidi(bytes, name); candidate = result.project; reports = result.diagnostics; }
      else if (ext === 'nbs') { const result = importNbs(bytes, name, nbsOptions); candidate = result.project; reports = result.diagnostics; }
      else throw new Error('请选择 MIDI、NBS、FLP 或 NBSX 文件。');
      validateProject(candidate);
      finishHeld.current();
      const previous = projectRef.current;
      if (!await confirmProjectReplacement()) return;
      if (projectRef.current !== previous) { setMessage('当前工程已更改，请重新打开文件。'); return; }
      adopt(candidate, name, ext === 'nbsx' ? path : undefined, reports);
      if (ext === 'nbsx' && reports.length) setMessage(reports[0].message);
      rememberProject(path);
      if (ext !== 'nbsx') { savedSnapshot.current = undefined; setDirty(true); }
      await clearPreviousRecovery(previous.id);
    } catch (error) { recordDiagnostic({ level: 'error', event: 'project.open.failed', fields: { error } }); openFailure(error); }
  }
  function cancelFlpImport() {
    flpOpenTicket.current++; setFlpImport(undefined); setModal(null); setMessage('已取消 FLP 导入。');
  }
  function isCurrentFlpImport(ticket: number, owner: { project: Project; generation: number; revision: number }) {
    return ticket === flpOpenTicket.current && projectRef.current === owner.project
      && numberEditOwner.current.generation === owner.generation && session.revision === owner.revision;
  }
  async function beginFlpImport(name: string, bytes: Uint8Array, path?: string) {
    finishHeld.current();
    const ticket = ++flpOpenTicket.current, owner = { ...numberEditOwner.current, project: projectRef.current, revision: session.revision };
    setFlpImport(undefined); setModal('flp-import'); setMessage(`正在读取 ${name}…`);
    try {
      let plan = await prepareFlpImport(bytes, name);
      if (!isCurrentFlpImport(ticket, owner)) return;
      if (path && window.desktop?.inspectFlpSamples) {
        try {
          const checks = await window.desktop.inspectFlpSamples(path, plan.channels.filter(channel => channel.kind === 0 && channel.sample).map(channel => ({ id: channel.id, path: channel.sample })));
          if (!isCurrentFlpImport(ticket, owner)) return;
          plan = withFlpSampleChecks(plan, checks);
        } catch { plan = { ...plan, warnings: [...plan.warnings, '本机采样文件未能核对，已采用默认映射。'] }; }
      }
      if (!isCurrentFlpImport(ticket, owner)) return;
      setFlpImport({ plan, path, ticket, owner }); setMessage('FLP 已读取，可直接导入或调整声道映射。');
    } catch (error) {
      if (ticket !== flpOpenTicket.current) return;
      setFlpImport(undefined); setModal(null); openFailure(error);
    } finally {
      if (ticket === flpOpenTicket.current && !isCurrentFlpImport(ticket, owner)) {
        cancelFlpImport(); setMessage('读取期间当前工程已更改，请重新打开 FLP。');
      }
    }
  }
  async function finishFlpImport(choices: FlpChannelChoice[]) {
    const pending = flpImport;
    if (!pending) return;
    if (flpCommitTicket.current === pending.ticket) return;
    if (!isCurrentFlpImport(pending.ticket, pending.owner)) { cancelFlpImport(); setMessage('当前工程已更改，请重新打开 FLP。'); return; }
    flpCommitTicket.current = pending.ticket;
    try {
      // Build and validate the complete replacement before discarding anything.
      const result = importFlp(pending.plan, choices);
      const previous = projectRef.current;
      if (!await confirmProjectReplacement()) return;
      if (!isCurrentFlpImport(pending.ticket, pending.owner)) return;
      adopt(result.project, pending.plan.filename, undefined, result.diagnostics); rememberProject(pending.path); savedSnapshot.current = undefined; setDirty(true);
      await clearPreviousRecovery(previous.id);
    } catch (error) { if (pending.ticket === flpOpenTicket.current) setMessage(error instanceof Error ? error.message : String(error)); }
    finally { if (flpCommitTicket.current === pending.ticket) flpCommitTicket.current = undefined; }
  }
  async function open() { if (!finishNumberDraft()) return; if (window.desktop) { try { const file = await window.desktop.openFile('project'); if (file) await openBytes(file.name, file.bytes, file.path); } catch (error) { openFailure(error); } } else fileInput.current?.click(); }
  function projectForSave(base = projectRef.current): Project {
    const next = structuredClone(base);
    if (portable && library) for (const id of new Set(renderNoteEvents(next, true).notes.map(n => n.effectiveInstrument))) {
      const sample = library.samples[id], ins = next.instruments.find(i => i.id === id);
      if (!sample || !ins || ins.assetId || next.audio.profileId !== library.profileId) continue;
      const assetId = `sample-${id}`; next.assets = next.assets.filter(a => a.id !== assetId);
      next.assets.push({ id: assetId, name: `${id}.ogg`, mime: 'audio/ogg', data: bytesToBase64(sample.bytes), sha1: sample.sha1 }); ins.assetId = assetId;
    }
    return next;
  }
  async function saveOriginalMidi() {
    try {
      const source = originalMidi(projectRef.current);
      if (!source) throw new Error('此工程没有嵌入的原始 MIDI 文件。');
      const saved = window.desktop ? await window.desktop.saveFile(source.name, source.bytes) : (download(source.name, source.bytes), source.name);
      if (saved) setMessage('已另存原始 MIDI；文件内容与导入时一致。');
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  async function save(as = false) {
    lastSaveError.current = '';
    try {
      if (!finishNumberDraft()) return false;
      if (!window.desktop && projectUsesExternalAudio(projectRef.current)) { setMessage('此工程使用工程旁音频资源，请使用桌面版保存，并与同名 .assets 文件夹一起移动。'); return false; }
      const pending = previewRecordingProject(projectRef.current, keysHeld.current.values(), engine.position(), editorDocumentKey);
      const snapshot = pending.project, next = projectForSave(snapshot), bytes = saveNbsx(next), name = `${next.name}.nbsx`;
      const saved = window.desktop ? await window.desktop.saveFile(name, bytes, as ? undefined : filePath) : (download(name, bytes), name);
      if (saved) {
        const matches = projectRef.current === snapshot || (pending.noteCount > 0 && recordingProjectsEqual(projectRef.current, snapshot));
        savedSnapshot.current = matches ? projectRef.current : snapshot; setFilePath(saved); setDirty(!matches); rememberProject(saved);
        setMessage(`已保存 ${name}${projectUsesExternalAudio(next) ? ' · 音频资源在同名 .assets 文件夹，移动时请一起移动' : portable ? ' · 便携工程' : ''}${pending.noteCount ? ' · 包含按下中的音符快照' : ''}`);
        if (matches) {
          if (window.desktop) await window.desktop.clearRecovery(snapshot.id).catch(error => setMessage(`工程已保存，但恢复副本未能清理：${String(error)}`));
          else localStorage.removeItem('nbsx-recovery');
          setRecovery(current => current?.projectId === snapshot.id ? null : current);
        }
        return projectRef.current === savedSnapshot.current && ![...keysHeld.current.values()].some(press => press.capture);
      }
      lastSaveError.current = '已取消保存，当前工程和恢复副本保持不变。'; return false;
    } catch (error) { lastSaveError.current = error instanceof Error ? error.message : String(error); setMessage(lastSaveError.current); }
    return false;
  }
  async function newProject(demo = false) {
    if (!finishNumberDraft()) return;
    finishHeld.current();
    const next = demo ? createDemo() : createProject(), previous = projectRef.current;
    if (!await confirmProjectReplacement() || projectRef.current !== previous) return;
    adopt(next);
    await clearPreviousRecovery(previous.id);
  }
  async function clearPreviousRecovery(projectId: string) {
    try {
      if (window.desktop) await window.desktop.clearRecovery(projectId);
      else { const cached = localStorage.getItem('nbsx-recovery'); if (cached && openNbsx(base64ToBytes(cached)).id === projectId) localStorage.removeItem('nbsx-recovery'); }
      setRecovery(current => current?.projectId === projectId ? null : current);
    } catch (error) { setMessage(`新工程已就绪；旧工程恢复副本未能清理：${String(error)}`); }
  }
  async function confirmProjectReplacement(): Promise<boolean> {
    if (!finishNumberDraft() || replacementPrompt.current) return false;
    if (projectRef.current === savedSnapshot.current) return true;
    stop();
    return new Promise(resolve => {
      replacementPrompt.current = { snapshot: projectRef.current, previousModal: modalRef.current, resolve };
      setReplacementSaving(false); setReplacementError(''); setModal('unsaved');
    });
  }
  async function resolveProjectReplacement(choice: 'save' | 'discard' | 'cancel') {
    const pending = replacementPrompt.current;
    if (!pending || replacementSavingRef.current) return;
    if (choice === 'save') {
      replacementSavingRef.current = true; setReplacementSaving(true);
      const saved = await save();
      replacementSavingRef.current = false; setReplacementSaving(false);
      if (!saved) { setReplacementError(lastSaveError.current || '尚未保存；当前工程与恢复副本保持不变。请重试保存或取消切换。'); return; }
    }
    if (replacementPrompt.current !== pending) return;
    replacementPrompt.current = undefined; setModal(pending.previousModal);
    pending.resolve(choice !== 'cancel' && projectRef.current === pending.snapshot);
  }
  function restoreRecovery() {
    if (!recovery) return;
    try {
      const reports: Diagnostic[] = [];
      const next = openNbsx(recovery.bytes, warning => reports.push(warning));
      adopt(next, recovery.name, undefined, reports, 'recover'); setRecovery({ ...recovery, projectId: next.id });
      savedSnapshot.current = undefined; setDirty(true); setModal(null);
      setMessage(['已恢复未保存的内容，请保存为 NBSX 工程。', ...reports.map(report => report.message)].join(' '));
    }
    catch (error) { setMessage(`恢复失败：${String(error)}`); }
  }
  async function discardRecovery() {
    try { if (window.desktop) await window.desktop.clearRecovery(); else localStorage.removeItem('nbsx-recovery'); setRecovery(null); setModal(null); }
    catch (error) { setMessage(`恢复副本未能清理：${String(error)}`); }
  }
  function undo() {
    if (playbackMode === 'native-compare') stop(); else finishHeld.current();
    const entry = session.step('undo',selectionSnapshot()); if (!entry) return;
    numberEditOwner.current = { project: entry.project, generation: numberEditOwner.current.generation + 1 };
    restoreSelection(entry.project, entry.selection, true);
    setDirty(entry.project !== savedSnapshot.current); setMessage(`撤销：${entry.label}`);
  }
  function redo() {
    if (playbackMode === 'native-compare') stop(); else finishHeld.current();
    const entry = session.step('redo',selectionSnapshot()); if (!entry) return;
    numberEditOwner.current = { project: entry.project, generation: numberEditOwner.current.generation + 1 };
    restoreSelection(entry.project, entry.selection, true);
    setDirty(entry.project !== savedSnapshot.current); setMessage(`重做：${entry.label}`);
  }
  function copyNotes(context: NoteCommandContext = { project: projectRef.current, focus, track, region, pattern, selected, selectedNotes, meterMap, sourceOrigin, editorDocumentKey }) {
    const { project, focus, track, selected, editorDocumentKey } = context;
    if (context.current && !context.current()) return false;
    if (!canCopyNotes(focus, track, selected)) return false;
    try {
      const next = createNoteClipboard(project, selected, track!.id, editorDocumentKey);
      if (context.current && !context.current()) return false;
      clipboard.current = next; setMessage(`已复制 ${selected.length} 个音符`); return true;
    }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return false; }
  }
  function cutNotes(context: NoteCommandContext = { project: projectRef.current, focus, track, region, pattern, selected, selectedNotes, meterMap, sourceOrigin, editorDocumentKey }) {
    const { focus, track, selected, selectedNotes } = context;
    if (context.current && !context.current()) return false;
    if (!canCutNotes(focus, track, selected)) return false;
    try {
      const previous = projectRef.current, next = createNoteClipboard(context.project, selected, track!.id, context.editorDocumentKey);
      if (context.current && !context.current()) return false;
      editNotes('剪切音符', notes => notes.filter(note => !selectedNotes.has(note.id)), context);
      if (projectRef.current === previous) return false;
      reportPianoEdit(context.pattern!.id, context.region!.id, { kind: 'delete', ids: selectedNotes });
      clipboard.current = next; setSelectedNotes(new Set()); setMessage(`已剪切 ${selected.length} 个音符`); return true;
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return false; }
  }
  function pasteNotes(duplicate = false, context: NoteCommandContext = { project: projectRef.current, focus, track, region, pattern, selected, selectedNotes, meterMap, sourceOrigin, editorDocumentKey }) {
    const { project, focus, track, region, pattern, selected, meterMap, sourceOrigin, editorDocumentKey } = context;
    if (context.current && !context.current()) return;
    if (focus !== 'piano') { setMessage('编曲区请使用“独立复制”；音符粘贴仅用于钢琴卷帘。'); return; }
    const notes = duplicate ? selected : clipboard.current?.notes ?? []; if (!region || !pattern || !canPasteNotes(track, pattern, notes)) return;
    const at = duplicate ? notes.reduce((end, note) => Math.max(end, note.tick + note.duration), 0) : region ? patternTickAt(positionRef.current, region, pattern) : 0;
    const targetTick = Math.max(0, meterMap.snap(sourceOrigin + at, preferences.snap ? project.ppq * 4 / preferences.snap : 1) - sourceOrigin);
    try {
      const snapshot = projectRef.current;
      const source = duplicate ? createNoteClipboard(snapshot, notes, track!.id, editorDocumentKey) : clipboard.current!;
      const plan = planNotePaste(snapshot, source, targetTick, track!.id, editorDocumentKey);
      if (context.current && !context.current()) return;
      commit('复制音符', next => {
        const pt = next.patterns.find(item => item.id === pattern.id)!, r = next.regions.find(item => item.id === region.id)!;
        if (plan.instruments.length) next.instruments = [...next.instruments, ...plan.instruments];
        if (plan.assets.length) next.assets = [...next.assets, ...plan.assets];
        pt.notes = [...pt.notes, ...plan.notes];
        const required = plan.notes.reduce((end, note) => Math.max(end, note.tick + 1), 1);
        growEditedPattern(next, r, pt, required);
      });
      if (projectRef.current === snapshot) return;
      if (!duplicate && plan.notes.length > 1) reportPianoEdit(pattern.id, region.id, { kind: 'paste', bounds: pianoPasteBounds(plan.notes) });
      setSelectedNotes(new Set(plan.notes.map(note => note.id))); setFocus('piano');
      if (plan.instruments.length || plan.assets.length) {
        const pastedProject = projectRef.current;
        void engine.loadProjectSamples(pastedProject).catch(error => { if (projectRef.current === pastedProject) setMessage(`粘贴音符已保留，但采样加载失败：${String(error)}`); });
      }
      if (plan.diagnostics.length) setMessage(plan.diagnostics.map(item => item.message).join(' '));
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function sameClipboardTarget() {
    const live = liveClipboardTarget.current;
    return live !== undefined && live.documentKey === clipboardTarget.documentKey && live.focus === clipboardTarget.focus
      && live.trackId === clipboardTarget.trackId && live.regionId === clipboardTarget.regionId && live.regions === clipboardTarget.regions && live.notes === clipboardTarget.notes
      && live.audioClips === clipboardTarget.audioClips && live.primaryAudioClip === clipboardTarget.primaryAudioClip
      && live.filter === clipboardTarget.filter && selectedRegionsRef.current === clipboardTarget.regions && instrumentFilterRef.current === clipboardTarget.filter;
  }
  function clipboardCommandTarget(action = '剪贴板操作') {
    if (projectRef.current !== project || numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current || !sameClipboardTarget()) {
      setMessage(`工程或选择已更改，请重新执行${action}。`); return;
    }
    if (!finishNumberDraft()) return;
    if (!sameClipboardTarget() || numberEditOwner.current.project !== projectRef.current) { setMessage(`工程或选择已更改，请重新执行${action}。`); return; }
    const snapshot = projectRef.current, owner = numberEditOwner.current;
    if (multi && focus === 'piano' && snapshot !== project) { setMessage('工程已更改，请重新执行本次操作。'); return; }
    const current = () => {
      const valid = projectRef.current === snapshot && numberEditOwner.current === owner && sameClipboardTarget();
      if (!valid) setMessage(`工程或选择已更改，请重新执行${action}。`);
      return valid;
    };
    const resolved = resolveEditorSelection(snapshot, { trackId: clipboardTarget.trackId, regionId: clipboardTarget.regionId, noteIds: [...clipboardTarget.notes], focus: clipboardTarget.focus });
    const timing = createMeterMap(snapshot);
    const context: NoteCommandContext = { project: snapshot, focus: clipboardTarget.focus, ...resolved, selected: resolved.notes, selectedNotes: clipboardTarget.notes,
      meterMap: timing, sourceOrigin: resolved.region && resolved.pattern ? patternOrigin(resolved.region, resolved.pattern) : 0, editorDocumentKey, current };
    return { snapshot, current, context, ids: new Set(clipboardTarget.regions), targetTrackId: clipboardTarget.trackId || undefined, filter: clipboardTarget.filter, primaryId: clipboardTarget.regionId };
  }
  function preparePianoGesture(): boolean {
    const target = clipboardCommandTarget('钢琴编辑');
    return !!target?.context.track && !!target.context.region && !!target.context.pattern && target.current();
  }
  function copiedKind(kind: 'notes' | 'regions' | 'audio') {
    lastClipboardKind.current = kind;
    if (kind !== 'regions') regionClipboard.current = undefined;
    if (kind !== 'notes') clipboard.current = undefined;
    if (kind !== 'audio') audioClipboard.current = undefined;
    setClipboardRevision(value => value + 1);
  }
  function captureMultiSelection(context: NoteCommandContext, cut = false): boolean {
    if (!multi || !context.current?.()) return false;
    try {
      const next = captureRollNotes(context.project, multi, context.selectedNotes, arrangementVisibility.visible, context.editorDocumentKey, cut);
      if (!context.current()) return false;
      if (cut) {
        commit('跨片段剪切音符', draft => {
          commitMultiRoll(draft, multi, multi.pattern.notes.filter(n => !context.selectedNotes.has(n.id)));
        });
        if (projectRef.current === context.project) return false;
        setSelectedNotes(new Set());
      }
      clipboard.current = next;
      copiedKind('notes');
      setMessage(`已${cut ? '剪切' : '复制'} ${next.notes.length} 个音符 · 在播放头粘贴到「写入」片段`);
      return true;
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return false; }
  }
  function pasteRollSelection(context: NoteCommandContext, duplicate = false) {
    const { project: snapshot, region: destination, current } = context;
    if (!destination || !current?.()) return;
    try {
      const source = duplicate && multi
        ? captureRollNotes(snapshot, multi, context.selectedNotes, arrangementVisibility.visible, context.editorDocumentKey)
        : clipboard.current;
      if (!source) return;
      const time = duplicate
        ? source.notes.reduce((end, n) => Math.max(end, n.tick + Math.max(1, n.duration)), 0)
        : positionRef.current;
      const at = duplicate ? time : context.meterMap.snap(time, preferences.snap ? snapshot.ppq * 4 / preferences.snap : 1);
      const plan = planRollPaste(snapshot, destination, multi, source, at, arrangementVisibility.visible, context.editorDocumentKey);
      if (!current()) return;
      let ids = new Set<string>();
      commit(duplicate ? '独立复制音符' : '粘贴音符', draft => { ids = plan.apply(draft); });
      if (projectRef.current === snapshot) return;
      setSelectedNotes(ids);
      setFocus('piano');
      const name = destination.name || context.pattern?.name || context.track?.name;
      setMessage([`已写入「${name}」· ${ids.size} 个音符 · ${context.meterMap.format(at)}`, ...plan.diagnostics.map(d => d.message)].join(' '));
      if (plan.instruments.length || plan.assets.length) {
        const pasted = projectRef.current;
        void engine.loadProjectSamples(pasted).catch(error => { if (projectRef.current === pasted) setMessage(`粘贴音符已保留，但采样加载失败：${String(error)}`); });
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function copySelection() {
    if (focus === 'arrangement' && selectedAudioClipsRef.current.size) return copyAudioSelection();
    const target = clipboardCommandTarget(); if (!target) return false;
    if (target.context.focus === 'piano') {
      if (multi) return captureMultiSelection(target.context);
      if (!copyNotes(target.context)) return false;
      copiedKind('notes'); return true;
    }
    try {
      const problem = regionGroupProblem(target.snapshot, target.ids, target.filter, true); if (problem) throw new Error(problem);
      const next = createRegionClipboard(target.snapshot, target.ids, editorDocumentKey, target.primaryId);
      if (!target.current()) return false;
      regionClipboard.current = next; copiedKind('regions'); setMessage(`已复制 ${next.regions.length} 个片段`); return true;
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return false; }
  }
  function cutSelection() {
    if (focus === 'arrangement' && selectedAudioClipsRef.current.size) { copyAudioSelection(true); return; }
    const target = clipboardCommandTarget(); if (!target) return;
    if (target.context.focus === 'piano') {
      if (multi) captureMultiSelection(target.context, true);
      else if (cutNotes(target.context)) copiedKind('notes');
      return;
    }
    try {
      const problem = regionGroupProblem(target.snapshot, target.ids, target.filter); if (problem) throw new Error(problem);
      const next = createRegionClipboard(target.snapshot, target.ids, editorDocumentKey, target.primaryId);
      if (!target.current()) return;
      commit('剪切所选片段', p => { deleteRegionGroup(p, target.ids); });
      if (projectRef.current === target.snapshot) return;
      regionClipboard.current = next; copiedKind('regions'); selectRegionGroup(new Set()); setMessage(`已剪切 ${next.regions.length} 个片段`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function pasteSelection() {
    if (lastClipboardKind.current === 'audio') { pasteAudioSelection(); return; }
    const target = clipboardCommandTarget(); if (!target) return;
    if (target.context.focus === 'piano') {
      if (lastClipboardKind.current !== 'notes') { setMessage(lastClipboardKind.current === 'regions' ? '剪贴板中是片段，请在编曲区粘贴。' : '剪贴板中没有音符。'); return; }
      if (multi || clipboard.current?.sourceTrackIds) pasteRollSelection(target.context);
      else pasteNotes(false, target.context);
      return;
    }
    if (lastClipboardKind.current !== 'regions' || !regionClipboard.current) { setMessage(lastClipboardKind.current === 'notes' ? '剪贴板中是音符，请在钢琴卷帘中粘贴。' : '剪贴板中没有片段。'); return; }
    try {
      const at = target.context.meterMap.snap(Math.max(0, positionRef.current), preferences.snap ? target.snapshot.ppq * 4 / preferences.snap : 1);
      const visible = new Set(filterTracks(target.snapshot.tracks, target.filter).map(item => item.id));
      const plan = planRegionPaste(target.snapshot, regionClipboard.current, at, target.targetTrackId, editorDocumentKey, visible);
      if (!target.current()) return;
      commit('粘贴片段', next => {
        next.tracks = next.tracks.concat(plan.tracks); next.patterns = next.patterns.concat(plan.patterns); next.regions = next.regions.concat(plan.regions);
        next.instruments = next.instruments.concat(plan.instruments); next.assets = next.assets.concat(plan.assets);
      });
      if (projectRef.current === target.snapshot) return;
      clipPlacement.current = { project: projectRef.current, regions: plan.regions };
      selectRegionGroup(new Set(plan.regions.map(item => item.id)), plan.primaryRegionId);
      const pastedProject = projectRef.current;
      if (plan.instruments.length || plan.assets.length) void engine.loadProjectSamples(pastedProject).catch(error => { if (projectRef.current === pastedProject) setMessage(`粘贴片段已保留，但采样加载失败：${String(error)}`); });
      const tracks = new Map(pastedProject.tracks.map(item => [item.id, item]));
      const hidden = plan.regions.filter(item => target.filter && tracks.get(item.trackId)?.instrumentId !== target.filter).length;
      setMessage([`已粘贴 ${plan.regions.length} 个片段`, hidden ? `${hidden} 个片段被筛选隐藏，可用“显示全部所选”查看。` : '', ...plan.diagnostics.map(item => item.message)].filter(Boolean).join(' '));
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function duplicate() {
    if (multi && focus === 'piano') {
      const target = clipboardCommandTarget();
      if (target) pasteRollSelection(target.context, true);
      return;
    }
    if (focus === 'piano') { if (selected.length) pasteNotes(true); return; }
    duplicateCurrentRegion();
  }
  function duplicateCurrentRegion() {
    if (selectedAudioClipsRef.current.size) { if (copyAudioSelection()) pasteAudioSelection(true); return; }
    if (!regionGroupEditable()) return;
    const previous = projectRef.current, originals = previous.regions.filter(item => selectedRegionsRef.current.has(item.id));
    let ids: string[] = []; commit('创建独立片段副本', p => { ids = duplicateRegionGroup(p, selectedRegionsRef.current)?.map(item => item.id) ?? []; });
    if (projectRef.current === previous) { setMessage('无法创建独立副本：工程范围或对象数量超限。'); return; }
    selectRegionGroup(new Set(ids), ids[Math.max(0, originals.findIndex(item => item.id === selectedRegion))]);
  }
  function copyAudioSelection(cut = false): boolean {
    if (!finishNumberDraft()) return false;
    try {
      const snapshot = projectRef.current, ids = new Set(selectedAudioClipsRef.current), visible = new Set(filterTracks(snapshot.tracks, instrumentFilterRef.current).map(t => t.id));
      const inspected = inspectAudioClipSelection(snapshot, ids, visible, !cut); if (!inspected.ok) throw new Error(inspected.reason);
      const next = createAudioClipClipboard(snapshot, ids, editorDocumentKey, primaryAudioClip);
      if (cut) commit('剪切音频片段', p => { deleteAudioClipGroup(p, ids, visible); });
      audioClipboard.current = next; copiedKind('audio'); if (cut) selectAudioClips(new Set());
      setMessage(`已${cut ? '剪切' : '复制'} ${next.clips.length} 个音频片段 · 可在本工程音频轨粘贴`); return true;
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return false; }
  }
  function pasteAudioSelection(duplicate = false) {
    if (focus !== 'arrangement' || !finishNumberDraft()) { setMessage('请在编曲区的音频轨粘贴音频片段。'); return; }
    const copied = audioClipboard.current; if (!copied) return;
    try {
      const snapshot = projectRef.current, timing = createTempoMap(snapshot), visible = new Set(filterTracks(snapshot.tracks, instrumentFilterRef.current).map(t => t.id));
      const at = duplicate ? Math.max(...copied.clips.map(c => timing.tick(timing.seconds(c.start) + c.durationSeconds))) : createMeterMap(snapshot).snap(Math.max(0, positionRef.current), preferences.snap ? snapshot.ppq * 4 / preferences.snap : 1);
      const plan = planAudioClipPaste(snapshot, copied, at, duplicate ? undefined : selectedTrack || undefined, editorDocumentKey, visible);
      commit(duplicate ? '独立复制音频片段' : '粘贴音频片段', p => { p.tracks.push(...plan.tracks); (p.audioClips ??= []).push(...plan.clips); p.assets.push(...plan.assets); });
      if (projectRef.current === snapshot) return;
      if (!duplicate) clipPlacement.current = { project: projectRef.current, audioClips: plan.clips };
      selectAudioClips(new Set(plan.clips.map(c => c.id)), plan.primaryClipId);
      setMessage(`已${duplicate ? '复制' : '粘贴'} ${plan.clips.length} 个音频片段 · 素材安全复用，片段可独立移动和静音`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function copyMovedRegions(changes: RegionMove[]) {
    if (!finishNumberDraft() || !changes.length) return;
    try {
      const snapshot = projectRef.current, ids = new Set(changes.map(item => item.id)), visible = arrangementTrackVisibility(snapshot,instrumentFilterRef.current).editable;
      const issue = regionGroupProblem(snapshot, ids, instrumentFilterRef.current); if (issue) throw new Error(issue);
      const copied = createRegionClipboard(snapshot, ids, editorDocumentKey, changes[0].id);
      const first = copied.regions.find(item => item.trackId === copied.tracks[0].id)!;
      const target = changes.find(item => item.id === first.id)!;
      const plan = planRegionPaste(snapshot, copied, Math.min(...changes.map(item => item.start)), target.trackId, editorDocumentKey, visible);
      commit('拖动复制片段', p => { p.tracks.push(...plan.tracks); p.patterns.push(...plan.patterns); p.regions.push(...plan.regions); p.instruments.push(...plan.instruments); p.assets.push(...plan.assets); });
      if (projectRef.current === snapshot) return;
      clipPlacement.current = { project: projectRef.current, regions: plan.regions };
      selectRegionGroup(new Set(plan.regions.map(item => item.id)), plan.primaryRegionId);
      setMessage(`已创建 ${plan.regions.length} 个独立片段副本；原片段保留`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function splitSelectedRegions() {
    if (selectedAudioClipsRef.current.size) { splitAudioSelection(); return; }
    const target = clipboardCommandTarget('片段拆分'); if (!target) return;
    try {
      const tick = Math.round(positionRef.current), visible = new Set(filterTracks(target.snapshot.tracks, target.filter).map(item => item.id));
      const problem = regionGroupProblem(target.snapshot, target.ids, target.filter); if (problem) { setMessage(problem); return; }
      const inspected = inspectRegionSplit(target.snapshot, target.ids, tick, visible);
      if (!inspected.ok) { setMessage(inspected.reason); return; }
      if (!target.current()) return;
      let result: ReturnType<typeof splitRegionGroup>;
      commit('在播放头拆分片段', next => { result = splitRegionGroup(next, target.ids, tick, visible); });
      if (!result || projectRef.current === target.snapshot) { setMessage('无法拆分片段，请检查片段范围或工程容量。'); return; }
      const right = new Map(result.pairs.map(pair => [pair.leftId, pair.rightId]));
      selectRegionGroup(new Set([...target.ids].map(id => right.get(id) ?? id)), right.get(target.primaryId) ?? target.primaryId);
      setMessage(`已拆分 ${result.pairs.length} 个片段，已选择右半段。`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function regionSplitProblem(value: Project, ids: ReadonlySet<string>, filter: string, tick: number, cachedProblem?: string, candidates?: readonly Region[]): string {
    const problem = cachedProblem ?? regionGroupProblem(value, ids, filter); if (problem) return problem;
    if (!Number.isFinite(tick)) return '播放头位置无效。';
    tick = Math.round(tick);
    let count = 0;
    for (const item of candidates ?? value.regions) if (ids.has(item.id)) {
      const delta = tick - item.start;
      if (delta <= 0 || delta >= item.length) continue;
      if (delta < 1 || item.length - delta < 1) return '播放头两侧需留有最小片段长度。';
      count++;
    }
    return count ? '' : '请将播放头移到所选片段内部。';
  }
  function regionGroupProblem(value: Project, ids: ReadonlySet<string>, filter: string, readOnly = false): string {
    if (!ids.size) return '请选择片段。';
    const tracks = new Map(value.tracks.map(item => [item.id, item]));
    const patterns = new Set(value.patterns.map(item => item.id));
    const group = value.regions.filter(item => ids.has(item.id));
    if (group.length !== ids.size || group.some(item => !tracks.has(item.trackId) || !patterns.has(item.patternId))) return '所选片段已失效，请重新选择。';
    const visible=arrangementTrackVisibility(value,filter).visible;
    const hidden=group.filter(item=>!visible.has(item.trackId)).length;
    const locked = !readOnly && group.some(item => tracks.get(item.trackId)?.locked);
    return [hidden ? `${hidden} 个所选片段被隐藏，请先显示全部所选。` : '', locked ? '所选片段包含锁定轨道，请先解锁。' : ''].filter(Boolean).join(' ');
  }
  function regionGroupEditable(ids:ReadonlySet<string>=selectedRegionsRef.current): boolean {
    if (numberEditOwner.current.generation !== numberGeneration || numberEditOwner.current.project !== projectRef.current || projectRef.current !== project) {
      setMessage('工程已更改，请重新选择后再操作。'); return false;
    }
    const problem = regionGroupProblem(projectRef.current, ids, instrumentFilterRef.current);
    if (problem) { setMessage(problem); return false; }
    return true;
  }
  function addTrack() {
    addProjectTrack(false);
  }
  function addDrumTrack() {
    addProjectTrack(true);
  }
  function openNoteEvents() {
    if (recordingRef.current || !finishNumberDraft()) return;
    if (focus!=='piano' || !region || !pattern) { setMessage('请先在钢琴卷帘中打开一个或多个片段。'); return; }
    setModal('note-events');
  }
  function locateEvents(source:NoteScopeSource, ids:ReadonlySet<string>) {
    if (!ids.size) throw new Error('请先在事件表中选择音符。');
    applyNoteFilter(source,ids,false);
    setPianoViewRequest(v=>({id:(v?.id ?? 0)+1,mode:'selection'}));
  }
  function applyEventTiming(snapshot:NoteScopeSource,plan:TimeShapePlan,accepted:boolean) {
    const source=plan.source;
    if (plan.command.kind!=='events' || recordingRef.current || source.project!==projectRef.current ||
        source.project!==snapshot.project || source.primary.id!==selectedRegion || source.roll!==multi ||
        snapshot.input!==selectedNotes || selectedRegionsRef.current!==selectedRegions ||
        instrumentFilter!==instrumentFilterRef.current || source.selected.some(hit=>!arrangementVisibility.editable.has(hit.track.id)))
      throw new Error('工程或事件表已变化，请重新打开。');
    const next=checkedSelection(snapshot,source.ids);
    stop();
    commit('微调事件时间',draft=>{commitTimeShape(draft,plan,accepted);});
    if (projectRef.current===source.project) throw new Error('事件时间未变化。');
    filteredNotes.current={ids:next,owners:filterOwners(snapshot,next)};
    filterHistory.current=undefined;
    setSelectedNotes(next);setFocus('piano');setModal(null);
    setPianoViewRequest(v=>({id:(v?.id ?? 0)+1,mode:'selection'}));
    setMessage('已微调 '+plan.changes.size+' 个音符事件 · 可一步撤销');
  }
  function openNoteFilter(initial?:NoteRule['kind']) {
    if (recordingRef.current || focus !== 'piano' || !pattern || !region || !finishNumberDraft()) return;
    setFilterStart(initial); setModal('note-filter');
  }
  function selectCycleNotes() {
    if (recordingRef.current || focus!=='piano' || !region || !pattern || !finishNumberDraft()) {
      if (!recordingRef.current && focus!=='piano') setMessage('请在钢琴卷帘中使用「选中循环区内起音」。');
      return;
    }
    try {
      const source=noteScopeSource(project,region.id,selectedNotes,arrangementVisibility.editable,multi);
      const plan=planCycleSelection(source);
      if (!plan.matched) { setMessage('循环区内没有可编辑的起音，原选区保持不变。'); return; }
      if (!plan.changed) { setMessage('已选中循环区内的 '+plan.matched+' 个可编辑起音。'); return; }
      applyNoteFilter(source,plan.next,false);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function selectKeyboardRows(from:number,to:number,mode:PitchRowMode) {
    if (!region || recordingRef.current || modal || projectRef.current!==project ||
        selectedRegionsRef.current!==selectedRegions || instrumentFilterRef.current!==instrumentFilter) return;
    try {
      const source=noteScopeSource(project,region.id,selectedNotes,arrangementVisibility.editable,multi);
      const ids=selectPitchRows(source,from,to,mode);
      return applyNoteFilter(source,ids,false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }
  function applyNoteFilter(source:NoteScopeSource, result:ReadonlySet<string>, restore:boolean) {
    if (recordingRef.current || projectRef.current !== source.project || source.primary.id !== selectedRegion ||
        source.roll !== multi || selectedRegionsRef.current !== selectedRegions || selectedNotes !== source.input ||
        instrumentFilter !== instrumentFilterRef.current || (restore && result !== restoreFilter))
      throw new Error('工程或选区已变化，请重新筛选。');
    const next=checkedSelection(source,result);
    filteredNotes.current={ids:next,owners:filterOwners(source,next)};
    filterHistory.current=restore ? undefined : {revision,regions:selectedRegions,primary:selectedRegion,
      filter:instrumentFilter,before:new Set(source.selected.map(hit=>hit.note.id)),after:next};
    setSelectedNotes(next); setFocus('piano'); setModal(null);
    setMessage(restore ? '已恢复筛选前的可编辑选区' : '已选 '+next.size+' 个音符 · 再次打开「按条件选择音符」可恢复原选区');
    return next;
  }
  function openRegionTranspose() {
    if (recordingRef.current || (focus==='piano' && !canEditSelection) || !selectedRegions.size ||
        selectedAudioClipsRef.current.size || !finishNumberDraft()) return;
    stop();setModal('transpose-regions');
  }
  function applyRegionTranspose(plan:RegionTransposePlan,accepted:boolean) {
    const s=plan.source;
    if (recordingRef.current || projectRef.current!==s.project ||
        selectedRegionsRef.current!==s.ids || selectedAudioClipsRef.current.size ||
        instrumentFilterRef.current!==s.filter ||
        (s.selection ? focus!=='piano' || selectedNotes!==s.selection.ids || s.selection.primaryId!==selectedRegion ||
          s.selection.roll!==multi : focus!=='arrangement'))
      throw new Error('工程或选区已变化，请重新选择。');
    commit(s.selection?'所选音符统一移调':'片段统一移调',draft=>{commitRegionTranspose(draft,plan,accepted);});
    if (projectRef.current===s.project) throw new Error('未能移调，请重新选择。');
    setModal(null);setMessage('已移调 '+s.noteIds.size+' 个音符 · '+plan.semitones+' 半音 · 可一步撤销');
  }
  function toggleNoteMute(ids:ReadonlySet<string>=selectedNotes) {
    if (recordingRef.current || focus!=='piano' || !region || !pattern || !finishNumberDraft()) return;
    if (projectRef.current!==project || selectedRegionsRef.current!==selectedRegions ||
        instrumentFilterRef.current!==instrumentFilter || ids.size!==selectedNotes.size) {
      setMessage('音符选区已更改，请重新选择。');return;
    }
    for (const id of ids) if (!selectedNotes.has(id)) { setMessage('音符选区已更改，请重新选择。');return; }
    try {
      const plan=noteMutePlan(project,region.id,selectedNotes,arrangementVisibility.editable,multi);
      if (editNotes(plan.mute?'静音所选音符':'取消所选音符静音',plan.edit))
        setMessage((plan.mute?'已静音 ':'已取消静音 ')+ids.size+' 个音符 · 原力度不变'+
          (!plan.mute && plan.zero?' · 零力度仍不发声':''));
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function selectMutedRegions() {
    if (recordingRef.current || focus!=='arrangement' || !finishNumberDraft() ||
        projectRef.current!==project || instrumentFilterRef.current!==instrumentFilter) return;
    const ids=mutedRegionIds(project,instrumentFilter);
    if (!ids.size) { setMessage('没有可编辑的静音 MIDI 片段，原选区不变。');return; }
    selectRegionGroup(ids,ids.has(selectedRegion)?selectedRegion:undefined);
    setMessage('已选 '+ids.size+' 个静音 MIDI 片段 · 不含锁定、折叠、筛选外或仅轨道静音的片段');
  }
  function toggleRegionMute(anchor?:Region) {
    if (recordingRef.current || focus!=='arrangement' || !selectedRegions.size ||
        selectedAudioClipsRef.current.size || !finishNumberDraft()) return;
    if (project!==projectRef.current || selectedRegions!==selectedRegionsRef.current ||
        instrumentFilter!==instrumentFilterRef.current || (anchor && !selectedRegionGeometry.includes(anchor))) {
      setMessage('片段或选区已变化，请重新选择。');return;
    }
    // Mixed states become uniformly muted. Undo restores the exact prior mix.
    const mute=selectedRegionGeometry.some(r=>!r.muted);
    try {
      commit(mute?'静音所选片段':'取消所选片段静音',p=>setRegionMute(p,selectedRegions,mute,instrumentFilter));
      if (projectRef.current!==project) setMessage((mute?'已静音 ':'已取消静音 ')+selectedRegions.size+' 个 MIDI 片段 · 共享源不变');
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function openNoteRepeat() {
    if (recordingRef.current || !canEditSelection || !pattern || !region || !finishNumberDraft()) return;
    stop();setModal('repeat-notes');
  }
  function applyNoteRepeat(plan:NoteRepeatPlan) {
    const s=plan.source;
    if (recordingRef.current || projectRef.current!==s.project || selectedNotes!==s.ids ||
        selectedRegionsRef.current!==selectedRegions || s.primaryId!==selectedRegion || s.roll!==multi ||
        instrumentFilterRef.current!==instrumentFilter || arrangementVisibility.editable!==s.editable ||
        focus!=='piano' || !canEditSelection)
      throw new Error('工程或选区已变化，请重新选择音符。');
    let last=new Set<string>();
    commit('多次重复音符',draft=>{last=commitNoteRepeat(draft,plan);});
    if (projectRef.current===s.project || !last.size) throw new Error('未能重复音符，请重新选择。');
    setSelectedNotes(last);setModal(null);setFocus('piano');
    setMessage('新增 '+plan.count+' 个音符 · 已选中最后一份 · 可一步撤销');
  }
  function openRegionRepeat() {
    if (recordingRef.current || focus!=='arrangement' || !selectedRegions.size ||
        selectedAudioClipsRef.current.size || !finishNumberDraft()) return;
    stop();setModal('repeat-regions');
  }
  function applyRegionRepeat(plan:RegionRepeatPlan) {
    if (recordingRef.current || projectRef.current!==plan.project ||
        selectedRegionsRef.current!==plan.ids || selectedAudioClipsRef.current.size ||
        instrumentFilterRef.current!==plan.filter || focus!=='arrangement')
      throw new Error('工程或选区已变化，请重新选择片段。');
    let last:string[]=[];
    commit('多次重复片段',draft=>{
      last=commitRegionRepeat(draft,plan).slice(-plan.originals.length).map(r=>r.id);
    });
    if (projectRef.current===plan.project || !last.length) throw new Error('未能重复片段，请重新选择。');
    const index=plan.originals.findIndex(r=>r.id===selectedRegion);
    selectRegionGroup(new Set(last),last[Math.max(0,index)]);
    setChordSelection(undefined);setModal(null);
    setMessage('新增 '+plan.count+' 个片段 · 已选中最后一份 · 可一步撤销');
  }
  function openRegionJoin() {
    if (recordingRef.current || focus!=='arrangement' || selectedRegions.size<2 ||
        selectedAudioClipsRef.current.size || !finishNumberDraft()) return;
    stop();setModal('join-regions');
  }
  function applyRegionJoin(plan:RegionJoinPlan,acceptVisibleOnly:boolean) {
    if (recordingRef.current || projectRef.current!==plan.project ||
        selectedRegionsRef.current!==plan.ids || selectedAudioClipsRef.current.size ||
        instrumentFilterRef.current!==plan.filter || focus!=='arrangement')
      throw new Error('工程或选区已变化，请重新选择片段。');
    commit('按轨合并片段',draft=>{commitRegionJoin(draft,plan,acceptVisibleOnly);});
    if (projectRef.current===plan.project) throw new Error('未能合并片段，请重新选择。');
    const ids=new Set(plan.rows.map(row=>row.first.id));
    const primary=plan.rows.find(row=>row.parts.some(r=>r.id===selectedRegion));
    selectRegionGroup(ids,(primary ?? plan.rows[0]).first.id);
    setChordSelection(undefined);setModal(null);
    setMessage('按轨合并 · '+plan.used+' 个片段 → '+ids.size+' 个片段，原位置不变 · 可一步撤销');
  }
  function openSourceEdit(mode:RegionSourceMode) {
    if (recordingRef.current || focus!=='arrangement' || !selectedRegions.size ||
        selectedAudioClipsRef.current.size || !finishNumberDraft()) return;
    stop(); setModal(mode==='unlink' ? 'unlink-source' : 'expand-loop');
  }
  function applySourceEdit(plan:RegionSourcePlan) {
    if (recordingRef.current || projectRef.current!==plan.project ||
        selectedRegionsRef.current!==plan.ids || selectedAudioClipsRef.current.size ||
        instrumentFilterRef.current!==plan.filter || focus!=='arrangement')
      throw new Error('工程或片段选区已变化，请重新选择。');
    const label=plan.mode==='unlink' ? '原位解除共享' : '展开片段循环';
    commit(label,draft=>{commitRegionSourceEdit(draft,plan);});
    if (projectRef.current===plan.project) throw new Error('未完成操作，请重新选择片段。');
    const ids=new Set(plan.targets.map(t=>t.region.id));
    selectRegionGroup(ids,ids.has(selectedRegion)?selectedRegion:plan.targets[0].region.id);
    setChordSelection(undefined);setModal(null);
    setMessage(label+' · '+ids.size+' 个片段，原位置不变 · 可一步撤销');
  }
  function openVoiceExtract() {
    if (recordingRef.current || !canEditSelection || !finishNumberDraft()) return;
    stop(); setModal('extract-voice');
  }
  function applyVoiceExtract(plan:VoicePlan, label:string) {
    const s=plan.source;
    if (recordingRef.current || projectRef.current!==s.project || selectedRegion!==s.primary.id ||
        selectedNotes!==s.input || selectedRegionsRef.current!==selectedRegions ||
        instrumentFilter!==instrumentFilterRef.current || s.roll!==multi)
      throw new Error('工程或所选声部已变化，请重新选择。');
    let result:ExtractedVoice | undefined;
    const action=plan.mode==='move' ? '分离所选音符' : '复制所选音符';
    commit(action, draft=>{result=commitVoiceExtraction(draft,plan,label);});
    const extracted=result as ExtractedVoice | undefined;
    if (!extracted || projectRef.current===s.project) throw new Error('没有完成分轨，请重新选择。');
    const ids=new Set(extracted.regions.map(r=>r.id));
    clipPlacement.current={project:projectRef.current,regions:extracted.regions};
    selectRegionGroup(ids,extracted.primaryId);
    const nextRoll=projectMultiRoll(projectRef.current,ids,extracted.primaryId,
      arrangementTrackVisibility(projectRef.current,instrumentFilter).visible);
    const selected=nextRoll?.pattern.notes ?? extracted.patterns[0].notes;
    setSelectedNotes(new Set(selected.map(n=>n.id)));
    setChordSelection(undefined); setFocus('piano'); setModal(null);
    setMessage(action+' · '+extracted.tracks.length+' 条新轨，'+extracted.regions.length+' 个独立片段 · 可一步撤销');
  }
  function openNoteShape(initial?:ShapeStart) {
    if (recordingRef.current || !canEditSelection || !finishNumberDraft()) return;
    stop(); setShapeStart(initial); setModal('note-shape');
  }
  function applyNoteShape(plan: ShapePlan | StrumPlan | ScalePlan | ReleasePlan | ArticulationPlan | SustainPlan | TimeShapePlan, accepted=false) {
    const source = plan.source;
    if (recordingRef.current || projectRef.current !== source.project || source.primary.id !== selectedRegion ||
        source.roll !== multi || selectedRegionsRef.current !== selectedRegions || selectedNotes.size !== source.ids.size ||
        [...selectedNotes].some(id => !source.ids.has(id)) ||
        source.selected.some(hit => !arrangementVisibility.editable.has(hit.track.id)))
      throw new Error('工程或音符选区已变化，请重新选择。');
    if ('timeRows' in plan) {
      const title=plan.command.kind==='reverse'?'音序反转':'时间缩放';
      commit(title,draft=>{commitTimeShape(draft,plan,accepted);});
      if (projectRef.current===source.project) throw new Error('音符时间未变化。');
      setModal(null);setFocus('piano');
      setMessage(title+' · 已调整 '+plan.changes.size+' 个音符 · 可一步撤销');
      return;
    }
    if ('pedalEvents' in plan) {
      commit('踏板转时值',draft=>{commitSustain(draft,plan,accepted);});
      if (projectRef.current===source.project) throw new Error('未转换踏板，请重新选择。');
      setModal(null); setFocus('piano');
      setMessage('踏板转时值 · 延长 '+plan.changes.size+' 个音符，移除 '+plan.pedalEvents.size+' 条 CC64 · 可一步撤销');
      return;
    }
    if ('cutRows' in plan) {
      if (plan.command.kind==='cut' && plan.command.tick!==Math.round(positionRef.current))
        throw new Error('播放头已移动，请重新打开切分。');
      let ids=new Set<string>();
      const glue=plan.command.kind==='glue';
      commit(glue ? '同音粘合' : '音符切分',draft=>{ids=commitArticulation(draft,plan,accepted,overview?.pattern.notes.length);});
      if (projectRef.current===source.project) throw new Error('没有可处理的选中音符。');
      setSelectedNotes(ids);setModal(null);setFocus('piano');
      setMessage((glue ? '同音粘合 · 移除 '+plan.removed : '音符切分 · 新增 '+plan.added)+' 次起音 · 可一步撤销');
      return;
    }
    if ('releaseRows' in plan && plan.command.kind==='playhead' && plan.command.tick!==Math.round(positionRef.current))
      throw new Error('播放头已移动，请重新打开时值编辑。');
    const label = 'releaseRows' in plan ? (plan.command.kind==='legato' ? '连奏' : '调整音符时值') : 'pitchRows' in plan ? '音高量化' : 'strokes' in plan ? '和弦扫弦' : plan.command.kind === 'trim' ? '修剪同音重叠' : plan.command.kind === 'contour' ? '多点力度曲线' : plan.command.kind === 'dynamics' ? '力度动态' : '力度渐变';
    commit(label, draft => {
      if ('pitchRows' in plan) commitScaleQuantize(draft,plan,accepted);
      else if ('releaseRows' in plan) commitReleases(draft,plan,accepted);
      else if ('strokes' in plan) commitStrum(draft,plan);
      else commitOutputShape(draft,plan,accepted);
    });
    if (projectRef.current===source.project) throw new Error('未写入音符，请重新选择。');
    setModal(null); setMessage(label + ' · 已调整 ' + plan.changes.size + ' 个音符 · 可一步撤销');
  }
  function openDrumSteps() {
    if (recordingRef.current || !finishNumberDraft()) return;
    stop(); setModal('drum-steps');
  }
  function applyDrumSteps(source: DrumSource, edits: StepDraft) {
    const p = projectRef.current;
    if (p !== source.project || recordingRef.current || selectedRegionsRef.current.size !== 1 ||
        !selectedRegionsRef.current.has(source.region.id) || !arrangementTrackVisibility(p,instrumentFilterRef.current).editable.has(source.track.id))
      throw new Error('工程或编辑目标已变化，请重新选择鼓组片段。');
    commit('编辑鼓组步进', draft => { commitDrumSteps(draft, source, edits); });
    setChordSelection(undefined); setSelectedNotes(new Set()); setModal(null);
    setMessage('鼓组步进已写入原片段 · 保留鼓组映射 · 可一步撤销');
  }
  function previewDrumSteps(source: Project, preview: Project) {
    return auditionTemporary(source,preview,'drum-steps');
  }
  async function auditionTemporary(source:Project,preview:Project,owner:'drum-steps'|'audition-phrase'|'note-shape') {
    const epoch = stopEpoch.current;
    const current = () => epoch === stopEpoch.current && source === projectRef.current && modalRef.current === owner;
    if (!current()) return;
    const backend = previewBackendForProject(source, library, !!window.desktop, playbackMode);
    if (backend.type === 'native' && window.desktop) {
      const request = await engine.nativeRequest(preview);
      if (!current()) return;
      const result = await window.desktop.renderNative(request);
      if (current()) await engine.auditionRendered(result.wav);
    } else {
      await ensurePreviewSamples();
      if (current()) await engine.auditionProject(preview);
    }
  }
  function openDrumPresetEditor() {
    if (!track || track.locked || !finishNumberDraft()) return;
    stop(); setDrumEditor({trackId:track.id}); setModal('drum-presets');
  }
  function editDrumRow(target: DrumRowTarget) {
    if (!track?.drumPresetId || track.locked || !finishNumberDraft()) return;
    stop(); setDrumEditor({trackId:track.id, target}); setModal('drum-presets');
  }
  function openTrackDrumPreset(value: Track) {
    const target = projectRef.current.tracks.find(item => item.id === value.id);
    if (!target?.drumPresetId || target.locked || !finishNumberDraft()) return;
    selectTrack(target); stop(); setDrumEditor({trackId:target.id}); setModal('drum-presets');
  }
  function addProjectTrack(drum: boolean) {
    const target = clipboardCommandTarget('添加轨道'); if (!target) return;
    try {
      if (target.snapshot.tracks.length >= 10000 || target.snapshot.patterns.length >= 100000 || target.snapshot.regions.length >= 100000) { setMessage('工程轨道或片段数量已达到上限。'); return; }
      const t = newTrack(`轨道 ${target.snapshot.tracks.length + 1}`, target.snapshot.tracks.length, target.context.track?.instrumentId ?? 'harp');
      const preset = drum ? { id: uid(), name: `基础鼓组 ${target.snapshot.tracks.length + 1}`, mappings: [36, 38, 42, 46].map((trigger, index) => ({ id: uid(), trigger, name: gmPercussionName(trigger) ?? '自定义映射', notes: [{ id: uid(), instrumentId: ['basedrum', 'snare', 'hat', 'hat'][index], midi: 66, offsetBeats: 0, durationBeats: .25, velocity: 1 }] })) } : undefined;
      if (preset) { t.name = `鼓组 ${target.snapshot.tracks.length + 1}`; t.instrumentId = 'basedrum'; t.drumPresetId = preset.id; }
      t.midiChannel = allocateTrackMidiChannel(projectRef.current);
      const p = { id: uid(), name: t.name, length: target.context.meterMap.at(0).barEnd, notes: [] };
      const r: Region = { id: uid(), trackId: t.id, patternId: p.id, start: 0, length: p.length, offset: 0, loop: false };
      if (!target.current()) return;
      commit(drum ? '添加鼓组轨道' : '添加轨道', next => { next.tracks.push(t); next.patterns.push(p); next.regions.push(r); if (preset) { next.drumPresets ??= []; next.drumPresets.push(preset); } }); selectRegion(r);
      if (drum) { setInstrumentFilter(''); setPrefs({ showInspector: true }); stop(); setDrumEditor({trackId:t.id}); setModal('drum-presets'); setMessage('鼓组轨道已创建 · 主卷帘使用 36 底鼓 / 38 军鼓 / 42 闭镲 / 46 开镲；实际音高在映射中编辑'); }
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function trackControlState(value: Project, id: string, filter: string) {
    const current = value.tracks.find(item => item.id === id), visible = filterTracks(value.tracks, filter), index = visible.findIndex(item => item.id === id);
    const hidden = !!current && index < 0, issue = !current ? '请选择轨道。' : hidden ? '当前轨道被筛选隐藏，请先显示当前轨道。' : '';
    const { children, affected, lockReason } = trackDeleteScope(value, id);
    const count = current ? value.regions.filter(r=>affected.has(r.trackId)).length+(value.audioClips??[]).filter(c=>affected.has(c.trackId)).length : 0;
    return { hidden, upIssue: issue || (index <= 0 ? '当前轨道已是第一条可见轨道。' : ''), downIssue: issue || (index === visible.length - 1 ? '当前轨道已是最后一条可见轨道。' : ''),
      deleteIssue: issue || lockReason, deleteDescription: current ? (current.audioGroup ? `删除分轨组“${current.name}”及其 ${children.length} 条子轨、${count} 个片段；可撤销恢复。` : `删除“${current.name}”及其 ${count} 个片段；可撤销恢复。`) : '请选择轨道。' };
  }
  function moveCurrentTrack(direction: -1 | 1) {
    const target = clipboardCommandTarget('轨道排序'); if (!target) return;
    try {
      const id = target.targetTrackId; if (!id) { setMessage('请选择轨道。'); return; }
      const current = target.snapshot.tracks.find(t => t.id === id);
      if (target.snapshot.arrangementTrackGroups?.length && current && canArrangeGroup(current)) {
        if (target.filter) { setMessage('清除筛选后调整轨道顺序。'); return; }
        const action = arrangementTrackStep(target.snapshot, id, direction);
        if (!action) { setMessage('没有可移动的同级轨道。'); return; }
        if (target.current()) commit('调整轨道顺序', project => { applyArrangementTrackAction(project, action); });
        return;
      }
      const visible = new Set(filterTracks(target.snapshot.tracks, target.filter).map(item => item.id));
      const inspected = inspectTrackMove(target.snapshot, id, direction, visible); if (!inspected.ok) { setMessage(inspected.reason); return; }
      if (!target.current()) return;
      commit(direction < 0 ? '上移轨道' : '下移轨道', next => { moveTrackInView(next, id, direction, visible); });
      if (projectRef.current !== target.snapshot) setMessage(`已${direction < 0 ? '上移' : '下移'}当前轨道。`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function deleteCurrentTrack(explicitId?: string) {
    try {
      const result = executeTrackDelete(() => clipboardCommandTarget('删除轨道'), explicitId, {
        selectionSnapshot, restoreSelection,
        commit(label, change) { commit(label, change); return projectRef.current; },
      });
      if (!result.ok) {
        if (result.reason) setMessage(result.reason);
        return;
      }
      if (explicitId) requestAnimationFrame(() => {
        const header = [...document.querySelectorAll<HTMLElement>('[data-testid="track-header"]')]
          .find(node => node.dataset.trackId === result.selection.trackId);
        (header ?? document.querySelector<HTMLElement>('.arrangement'))?.focus();
      });
      setMessage(`已删除轨道“${result.name}”，可撤销恢复。`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  function createRegion(trackId: string, tick: number) {
    const t = project.tracks.find(t => t.id === trackId); if (!t || t.locked || t.kind==='audio') return;
    const start = Math.max(0, meterMap.barSnap(tick, 'floor'));
    const pt = { id: uid(), name: `${t.name} · 片段`, length: meterMap.at(start).barEnd - start, notes: [] };
    const r: Region = { id: uid(), trackId, patternId: pt.id, start, length: pt.length, offset: 0, loop: false };
    commit('新建片段', next => { next.patterns.push(pt); next.regions.push(r); }); selectRegion(r);
  }
  function deleteSelection() {
    if (selectedGlobalChord) {
      removeGlobalChord(selectedGlobalChord.groupStart, selectedGlobalChord.chordStart);
      return;
    }
    if (focus === 'arrangement' && selectedAudioClipsRef.current.size) {
      if (!finishNumberDraft()) return;
      const snapshot=projectRef.current;
      // Select All already scopes itself to editable lanes. A manually
      // assembled or stale selection must never become a partial Delete.
      const {visible}=arrangementTrackVisibility(snapshot,instrumentFilterRef.current);
      const ids=new Set(selectedAudioClipsRef.current);
      const inspection=inspectAudioClipSelection(snapshot,ids,visible);
      if(!inspection.ok){setMessage(inspection.reason);return;}
      try {
        commit('删除音频片段', p=>{deleteAudioClipGroup(p,ids,visible);});
        if(projectRef.current===snapshot)return;
        selectAudioClips(new Set());setMessage('已删除所选音频片段，可撤销恢复。');
      } catch(error) {setMessage(error instanceof Error?error.message:String(error));}
      return;
    }
    if (focus === 'piano') {
      if (!canEditSelectedNotes(multi ? rollTrack : track, multi ? rollPattern : pattern, selectedNotes)) return;
      if (editNotes('删除音符', notes => changeSelectedNotes(notes, selectedNotes, () => undefined))) {
        if (region && pattern && !multi) reportPianoEdit(pattern.id, region.id, { kind: 'delete', ids: selectedNotes });
        setSelectedNotes(new Set());
      }
    } else {
      const previous=projectRef.current;
      // Validate the original set, as the menu does. Filtering first would
      // silently erase just the unlocked part of a mixed Shift selection.
      const requested=new Set(selectedRegionsRef.current);
      if(!requested.size||!regionGroupEditable(requested))return;
      commit(requested.size>1?'删除所选片段':'删除片段',p=>{deleteRegionGroup(p,requested);});
      if (projectRef.current === previous) return;
      const ids = new Set<string>(); selectedRegionsRef.current = ids; setSelectedRegions(ids);
      setSelectedRegion(''); setSelectedNotes(new Set());
    }
  }
  function changeExportOptions(patch: Partial<ExportOptions>) {
    const next = { ...exportOwner.current.context, ...patch, project: projectRef.current };
    syncExportOwner(exportOwner.current, next);
    setExportFormat(next.format); setNbsVersion(next.nbsVersion); setNbsTempoPreset(next.nbsTempoPreset); setNativeAudio(next.nativeAudio);
    setNbsEchoLayers(!!next.nbsEchoLayers);
    setPrepared(undefined); setExportError(undefined);
  }
  function openExport() {
    if (!finishNumberDraft()) return;
    if (exportOwner.current.context.nbsEchoLayers) changeExportOptions({ nbsEchoLayers: false });
    setPrepared(undefined); setExportError(undefined); setModal('export');
  }
  async function prepareExport(ticket: ExportTicket): Promise<PreparedExport> {
    const snapshot = ticket.context;
    let output: Pick<PreparedExport, 'name' | 'bytes' | 'diagnostics'>;
    if (snapshot.format === 'mid') { const result = exportMidi(snapshot.project); output = { name: `${snapshot.project.name}.mid`, ...result }; }
    else if (snapshot.format === 'nbs') {
      const result = snapshot.nbsEchoLayers
        ? exportNbs(snapshot.project, snapshot.nbsVersion, snapshot.nbsTempoPreset, { separateEchoLayers: true })
        : exportNbs(snapshot.project, snapshot.nbsVersion, snapshot.nbsTempoPreset);
      output = { name: `${snapshot.project.name}.nbs`, ...result };
    }
    else if (snapshot.nativeAudio) {
      if (!window.desktop || !snapshot.library?.nativeLibrary) throw new Error('原生音频引擎不可用。请加载匹配游戏资源，或取消原生混音选项后使用 Web Audio 近似导出。');
      const result = await window.desktop.renderNative(await engine.nativeRequest(snapshot.project));
      output = { name: `${snapshot.project.name}.wav`, bytes: result.wav, diagnostics: [{ severity: 'info', code: 'backend', message: result.backend }, ...result.warnings.map(message => ({ severity: 'warning' as const, code: 'native-audio', message }))] };
    } else {
      await ensurePreviewSamples();
      const bytes = await engine.renderWeb(snapshot.project); output = { name: `${snapshot.project.name}.wav`, bytes, diagnostics: [{ severity: 'warning', code: 'web-audio', message: '此文件使用 Web Audio 预览引擎渲染，尚未通过游戏录音验收。' }] };
    }
    return { ...ticket, ...output };
  }
  async function finishExport() {
    if (busy || exportRunning.current) return;
    exportRunning.current = true;
    let ticket: ExportTicket | undefined;
    try {
      if (!finishNumberDraft()) return;
      syncExportOwner(exportOwner.current, { ...exportOwner.current.context, project: projectRef.current, open: modalRef.current === 'export' });
      ticket = { ...exportOwner.current };
      if (!ticket.context.open) return;
      setBusy(true); setExportError(undefined);
      recordDiagnostic({ level: 'info', event: 'export.started', fields: { format: ticket.context.format } });
      const output = prepared && isCurrentExport(exportOwner.current, prepared, projectRef.current, true) ? prepared : await prepareExport(ticket);
      if (!isCurrentExport(exportOwner.current, ticket, projectRef.current, modalRef.current === 'export')) {
        if (modalRef.current === 'export') setMessage('工程或导出设置已更改，请再次导出。');
        return;
      }
      setPrepared(output);
      const errors = output.diagnostics.filter(item => item.severity === 'error');
      if (errors.length) throw new Error(errors.map(item => item.message).join('\n'));
      exportSaving.current = true;
      const saved = window.desktop ? await window.desktop.saveFile(output.name, output.bytes) : (download(output.name, output.bytes), output.name);
      if (saved && isCurrentExport(exportOwner.current, ticket, projectRef.current, modalRef.current === 'export')) {
        recordDiagnostic({ level: 'info', event: 'export.completed', fields: { format: ticket.context.format, bytes: output.bytes.length } });
        const warnings = output.diagnostics.filter(item => item.severity === 'warning');
        setMessage(`已导出 ${output.name}${warnings.length ? ` · ${warnings.length} 条转换提示` : ''}`);
        if (!warnings.length) setModal(null);
      }
    } catch (error) {
      recordDiagnostic({ level: 'error', event: 'export.failed', fields: { format: ticket?.context.format, error } });
      if (ticket && isCurrentExport(exportOwner.current, ticket, projectRef.current, modalRef.current === 'export')) {
        const text = error instanceof Error ? error.message : String(error); setExportError({ ticket, message: text }); setMessage(text);
      }
    }
    finally { exportRunning.current = false; exportSaving.current = false; setBusy(false); }
  }
  async function importReference(file?: { name: string; bytes: Uint8Array }) {
    try {
      const selected = file ?? await window.desktop?.openFile('reference'); if (!selected) { if (!window.desktop) referenceInput.current?.click(); return; }
      const id = uid(), asset = { id, name: selected.name, mime: `audio/${selected.name.split('.').at(-1)}`, data: bytesToBase64(selected.bytes) };
      await engine.loadReference({ ...projectRef.current, assets: [asset], reference: { assetId: id, startTick: 0, gain: .7 } });
      stop(); commit('导入参考音频', p => { p.assets.push(asset); p.reference = { assetId: id, startTick: 0, gain: .7 }; });
      setMessage(`参考音频已导入：${selected.name}`);
    } catch (error) { setMessage(String(error)); }
  }
  const audioPeakAssets=useRef(project.assets);
  useEffect(()=>{let alive=true;if(audioPeakAssets.current!==project.assets){audioPeakAssets.current=project.assets;setAudioPeaks({});}void engine.loadTimelineAudio(project).then(()=>{if(alive)setAudioPeaks(Object.fromEntries((project.audioClips??[]).map(c=>[c.assetId,engine.audioClipPeaks(c.assetId)!]).filter(([,p])=>!!p)));}).catch(error=>{if(alive)setMessage(String(error));});return()=>{alive=false;};},[project.assets,project.audioClips]);
  useEffect(()=>window.desktop?.onAudioAssistProgress?.(p=>setAudioImport(old=>old?.id===p.id?{...old,message:p.message}:old)),[]);
  function finishAudioTask(generation: number) {
    if (generation !== audioImportGeneration.current) return;
    audioTask.current = undefined;
    setAudioImport(undefined);
  }
  function cancelAudioTask() {
    const id = audioTask.current;
    if (!id) return;
    finishAudioTask(++audioImportGeneration.current);
    void window.desktop?.cancelAudioAssist?.(id);
  }
  function resetAudioTools() {
    cancelAudioTask();
    setAudioDropOptions(undefined);
    setAudioTarget(undefined);
    setChordEditTarget(undefined);
    setChordSelection(undefined);
  }
  async function importArrangementAudio(files: (File | AudioAssistFileSelection)[], tick: number, trackId?: string, mode: 'tracks' | 'sequence' = 'tracks') {
    if (audioTask.current || !files.length) return;
    if (files.some(file => !ARRANGEMENT_AUDIO_FORMATS.test(file.name))) { setMessage(`音频导入支持 ${ARRANGEMENT_AUDIO_FORMAT_LABEL}。`); return; }
    if (files.some(file => file.size < 44)) { setMessage('音频文件为空或已损坏。'); return; }
    const before = projectRef.current, target = before.tracks.find(item => item.id === trackId);
    if (trackId && (target?.kind !== 'audio' || target.audioGroup || target.locked)) { setMessage('请选择未锁定的普通音频轨道。'); return; }
    const start = window.desktop?.startAudioAssist;
    if (!start) { setMessage('音频轨道导入需要桌面本地后台。'); return; }
    const generation = ++audioImportGeneration.current, results: AudioAssistResult[] = [];
    let inlineBytes = 0;
    stop();
    try {
      for (const file of files) {
        const id = uid();
        audioTask.current = id;
        setAudioImport({ id, name: file.name, message: '正在导入完整音频…', kind: 'import' });
        let input: { sourceHandle: string } | { bytes: Uint8Array };
        if ('handle' in file) input = { sourceHandle: file.handle };
        else {
          const selected = await window.desktop?.openDroppedAudio?.(file);
          if (generation !== audioImportGeneration.current) return;
          if (selected) input = { sourceHandle: selected.handle };
          else {
            inlineBytes += file.size;
            if (file.size > AUDIO_DROP_MAX_BYTES || inlineBytes > 256 * 1024 ** 2) {
              throw new Error('无法读取文件路径时，拖入每个文件最多 64 MB、每批最多 256 MB。大文件可用「文件 → 导入音频文件」。');
            }
            input = { bytes: new Uint8Array(await file.arrayBuffer()) };
          }
        }
        if (generation !== audioImportGeneration.current) return;
        results.push(await start({ id, name: file.name, ...input, decodeOnly: true, detectTempo: true, separation: false }));
        if (generation !== audioImportGeneration.current) return;
      }
      if (projectRef.current !== before) { setMessage('导入期间工程已更改，请重新选择导入位置。'); return; }
      const added: AudioClip[] = [], detected = results[0].workspace.tempoAnalysis;
      const tempoPlan = results.length === 1 ? planAudioTempo(before, tick, {
        id: '', offsetSeconds: 0, durationSeconds: results[0].workspace.duration, tempoAnalysis: detected,
      }, 'auto', preferences.metronome) : { start: tick };
      commit(tempoPlan.tempos ? '导入音频并适配曲速' : '导入音频片段', p => {
        if (tempoPlan.tempos) p.tempos = tempoPlan.tempos;
        const timing = createTempoMap(p);
        let at = tempoPlan.start;
        for (const result of results) {
          added.push(...appendAudioResult(p, result, at, undefined, mode === 'sequence' || files.length === 1 ? trackId : undefined));
          if (mode === 'sequence') at = timing.tick(timing.seconds(at) + result.workspace.duration);
        }
      });
      selectAudioClips(new Set(added.map(clip => clip.id)), added[0]?.id);
      setInstrumentFilter('');
      if (results.length > 1) {
        setMessage(`已导入 ${files.length} 个完整音频片段 · ${results.filter(result => result.workspace.tempoAnalysis).length} 个检测到曲速 · 保持原放置方式与工程速度`);
      } else if (detected && tempoPlan.anchor !== undefined) {
        const bar = createMeterMap(before).at(tempoPlan.anchor).bar;
        const anchor = detected.downbeat ? '小节重拍' : '首拍';
        const decision = detected.stable === false ? '拍速有变化，保留工程速度' : tempoPlan.tempos ? '已应用到工程速度' : '保留工程速度';
        setMessage(`已导入 ${results[0].workspace.name} · ${detected.stable === false ? '约 ' : ''}${detected.bpm} BPM · ${anchor}对齐第 ${bar} 小节 · ${decision}`);
      } else setMessage(`已导入完整音频 · 未找到可靠拍点 · 保持原位置与工程速度${results[0].workspace.tempoDetection === 'spectral' ? ' · 神经网络未就绪' : ''}`);
    } catch (error) {
      if (generation === audioImportGeneration.current) setMessage(`音频导入失败，工程未改动：${String(error)}`);
    } finally { finishAudioTask(generation); }
  }
  async function chooseArrangementAudio(trackId = selectedTrack) {
    if (audioPickerOpen.current || audioTask.current || modalRef.current || !finishNumberDraft()) return;
    const choose = window.desktop?.chooseAudioAssistInput;
    if (!choose) { setMessage('音频文件选择器需要 NeoNBS 桌面版。'); return; }
    const before = projectRef.current, tick = positionRef.current;
    const target = before.tracks.find(item => item.id === trackId && item.kind === 'audio');
    if (target?.locked || target?.audioGroup) { setMessage('请选择未锁定的普通音频轨道。'); return; }
    audioPickerOpen.current = true;
    try {
      const file = await choose('arrangement');
      if (!file) return;
      if (projectRef.current !== before || modalRef.current) { setMessage('工程或导入目标已更改，请重新选择文件。'); return; }
      await importArrangementAudio([file], tick, target?.id);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { audioPickerOpen.current = false; }
  }
  function dropArrangementAudio(files:File[],tick:number,trackId?:string){if(files.length>1){setAudioDropOptions({files,tick,trackId,revision:session.revision});setModal('audio-import-options');return;}void importArrangementAudio(files,tick,trackId);}
  function applyAudioDrop(mode: 'tracks' | 'sequence') {
    if (!audioDropOptions) return;
    const { files, tick, trackId, revision: baseRevision } = audioDropOptions;
    setModal(null);
    setAudioDropOptions(undefined);
    if (session.revision !== baseRevision) { setMessage('工程已更改，请重新拖入音频。'); return; }
    void importArrangementAudio(files, tick, mode === 'sequence' ? trackId : undefined, mode);
  }
  async function dropFiles(files: File[], tick: number, trackId?: string) {
    if (!files.length || modalRef.current) return;
    if (hubVisible.current && (files.length !== 1 || !/\.(mid|midi|nbs|nbsx|flp)$/i.test(files[0].name))) {
      setHubError('请选择一个 NBSX、MIDI、NBS 或 FLP 工程文件。'); return;
    }
    const audio = files.filter(file => ARRANGEMENT_AUDIO_FORMATS.test(file.name));
    if (audio.length === files.length) {
      if (files.length > 16) { setMessage('每次最多拖入 16 个音频文件。'); return; }
      if (audioTask.current) { setMessage('请等待当前音频任务完成，再拖入新文件。'); return; }
      if (!finishNumberDraft()) return;
      const target = projectRef.current.tracks.find(track => track.id === trackId);
      dropArrangementAudio(files, tick, target?.kind === 'audio' ? target.id : undefined);
      return;
    }
    if (audio.length || files.length !== 1) { setMessage('请分别拖入音频与工程文件。MIDI / NBS / NBSX / FLP 每次导入一个文件；本次未导入任何文件。'); return; }
    const file = files[0];
    if (!/\.(mid|midi|nbs|nbsx|flp)$/i.test(file.name)) { setMessage(`支持拖入 MIDI / NBS / NBSX / FLP，或 ${ARRANGEMENT_AUDIO_FORMAT_LABEL} 音频。`); return; }
    try {
      const native = await window.desktop?.openDroppedProject?.(file);
      if (native) await openBytes(native.name, native.bytes, native.path);
      else await openBytes(file.name, new Uint8Array(await file.arrayBuffer()));
    }
    catch (error) { openFailure(`导入失败：${String(error)}`); }
  }
  function moveAudioClip(id: string, start: number, trackId: string) {
    const previous = projectRef.current, source = previous.audioClips?.find(clip => clip.id === id);
    if (!source || project !== previous) return;
    stop();
    commit('移动音频片段', p => {
      const clip = p.audioClips?.find(item => item.id === id), target = p.tracks.find(item => item.id === trackId);
      if (clip && target?.kind === 'audio' && !target.audioGroup && !target.locked && !p.tracks.find(t => t.id === clip.trackId)?.locked) {
        clip.start = start; clip.trackId = trackId;
      }
    });
    if (projectRef.current !== previous && source.trackId !== trackId) {
      const moved = projectRef.current.audioClips?.find(clip => clip.id === id);
      if (moved) {
        clipPlacement.current = { project: projectRef.current, audioClips: [moved] };
        setSelectedTrack(trackId);
      }
    }
  }
  function trimAudioClip(id: string, edge: AudioTrimEdge, tick: number) {
    const expected = project.audioClips?.find(clip => clip.id === id);
    if (!expected || !finishNumberDraft()) return;
    const snapshot = projectRef.current;
    if (!snapshot.audioClips?.includes(expected) || snapshot.tracks.find(track => track.id === expected.trackId)?.locked) return;
    const timing = createTempoMap(snapshot);
    const range = planAudioTrim(expected, timing, edge, tick, audioSourceDuration(snapshot, expected, audioPeaks[expected.assetId]?.duration));
    if (!range) return;
    const next = audioClipWithRange(expected, range);
    stop();
    commit('调整音频片段边界', p => {
      const index = p.audioClips!.findIndex(clip => clip.id === id);
      p.audioClips![index] = next;
    });
    selectAudioClips(new Set([id]), id);
    setMessage('已调整音频片段的可见范围。');
  }
  function splitAudioSelection(anchor?: AudioClip) {
    if (focus !== 'arrangement' || modalRef.current || !finishNumberDraft()) return;
    const snapshot = projectRef.current;
    const selected = selectedAudioClipsRef.current;
    const ids = anchor && !selected.has(anchor.id) ? new Set([anchor.id]) : new Set(selected);
    const primary = anchor?.id ?? primaryAudioClip;
    try {
      const visible = new Set(filterTracks(snapshot.tracks, instrumentFilterRef.current).map(track => track.id));
      const split = planAudioSplit(snapshot, ids, positionRef.current, visible);
      if (!split.ok) { setMessage(split.reason); return; }
      const { clips, pairs } = prepareAudioSplit(snapshot, split.cuts);
      stop();
      commit('在播放头拆分音频片段', p => { p.audioClips = clips; });
      selectAudioClips(new Set([...ids].map(id => pairs.get(id)?.after.id ?? id)), pairs.get(primary)?.after.id ?? primary);
      setMessage(`已拆分 ${pairs.size} 个音频片段，已选择右半段。`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  async function exportSelectedAudioRegions(anchor?: AudioClip) {
    if (exportingAudioRegions.current || modalRef.current) return;
    const exportRegions = window.desktop?.exportAudioRegions;
    if (!exportRegions) { setMessage('导出音频片段需要 NeoNBS 桌面版。'); return; }
    const snapshot = projectRef.current, selected = selectedAudioClipsRef.current;
    const ids = anchor && !selected.has(anchor.id) ? new Set([anchor.id]) : selected;
    const tracks = filterTracks(snapshot.tracks, instrumentFilterRef.current)
      .filter(track => !audioTrackParents(snapshot.tracks, track).some(parent => parent.audioGroup?.collapsed));
    const inspected = inspectAudioClipSelection(snapshot, ids, new Set(tracks.map(track => track.id)), true);
    if (!inspected.ok) { setMessage(inspected.reason); return; }
    if (inspected.clips.length > MAX_AUDIO_EXPORT_REGIONS) { setMessage(`每批最多导出 ${MAX_AUDIO_EXPORT_REGIONS} 个音频片段。`); return; }
    const assets = new Map(snapshot.assets.map(asset => [asset.id, asset]));
    const sources: AudioRegionExportRequest['sources'] = [], indices = new Map<string, number>();
    try {
      const regions = inspected.clips.map(clip => {
        let source = indices.get(clip.assetId);
        if (source === undefined) {
          const asset = assets.get(clip.assetId);
          if (!asset?.audioFile && !asset?.data) throw new Error(`请先重新定位音频素材：${clip.name}`);
          source = sources.length;
          indices.set(clip.assetId, source);
          sources.push(asset.audioFile ? { file: asset.audioFile } : { data: asset.data! });
        }
        return { source, name: clip.name, offsetSeconds: clip.offsetSeconds, durationSeconds: clip.durationSeconds };
      });
      exportingAudioRegions.current = true;
      setMessage(`正在导出 ${regions.length} 个音频片段…`);
      const files = await exportRegions({ sources, regions });
      setMessage(files ? `已导出 ${files.length} 个音频片段为 WAV。` : '已取消片段导出。');
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { exportingAudioRegions.current = false; }
  }
  async function runClipTempo(clip: AudioClip, action: AudioTempoAction) {
    const before = projectRef.current;
    if (audioTask.current || modalRef.current) { setMessage('请等待当前音频任务结束。'); return; }
    if (action === 'halve-tempo' || action === 'double-tempo') {
      const estimate = clip.tempoAnalysis;
      if (!estimate) return;
      const bpm = Math.round(estimate.bpm * (action === 'halve-tempo' ? .5 : 2) * 100) / 100;
      if (bpm < 45 || bpm > 240) return;
      commit('修正片段曲速倍数', p => {
        p.audioClips!.find(item => item.id === clip.id)!.tempoAnalysis = { ...estimate, bpm };
      });
      setMessage(`片段曲速已修正为 ${bpm} BPM · 可在片段菜单应用到工程`);
      return;
    }
    if (action !== 'detect-tempo') {
      const lead = visibleFirstBeat(clip);
      if (lead === undefined) { setMessage('当前片段范围没有检测到可对齐的拍点。'); return; }
      const timing = createTempoMap(before);
      const beatPosition = timing.tick(timing.seconds(clip.start) + lead);
      const plan = planAudioTempo(before, beatPosition, clip, action === 'apply-tempo' ? 'adapt' : 'keep', false, action === 'apply-tempo');
      stop();
      commit(action === 'apply-tempo' ? '应用片段曲速并对齐' : '对齐音频首拍', p => {
        p.audioClips!.find(item => item.id === clip.id)!.start = plan.start;
        if (plan.tempos) p.tempos = plan.tempos;
      });
      setMessage(`${clip.tempoAnalysis!.bpm} BPM · 首拍对齐 ${createMeterMap(before).format(plan.anchor!)}${action === 'apply-tempo' ? plan.tempos ? ' · 已应用到工程速度' : ' · 工程速度已匹配' : ''}`);
      return;
    }
    const start = window.desktop?.startAudioAssist;
    const asset = before.assets.find(item => item.id === clip.assetId);
    if (!start || !asset || !asset.audioFile && !asset.data) { setMessage('请先在桌面版定位音频素材。'); return; }
    const generation = ++audioImportGeneration.current, id = uid();
    stop();
    audioTask.current = id;
    setAudioImport({ id, name: clip.name, message: '正在检测曲速与首拍…', kind: 'tempo' });
    try {
      const result = await start({ id, name: clip.name, decodeOnly: true, detectTempo: true, separation: false,
        ...(asset.audioFile ? { sourceAsset: asset.audioFile } : { bytes: base64ToBytes(asset.data!) }),
        sourceRange: { offsetSeconds: clip.offsetSeconds, durationSeconds: clip.durationSeconds },
      });
      if (generation !== audioImportGeneration.current) return;
      if (projectRef.current !== before) { setMessage('曲速检测期间工程已更改，请重试。'); return; }
      const tempo = result.workspace.tempoAnalysis;
      if (!tempo) { setMessage(`没有找到可靠拍点；保留片段和工程速度。${result.workspace.tempoDetection === 'spectral' ? ' 神经网络未就绪。' : ''}`); return; }
      commit('检测片段曲速', p => {
        p.audioClips!.find(item => item.id === clip.id)!.tempoAnalysis = { ...tempo, firstBeatSeconds: tempo.firstBeatSeconds + clip.offsetSeconds };
      });
      setMessage(`检测到 ${tempo.stable === false ? '约 ' : ''}${tempo.bpm} BPM · ${tempo.method === 'beat-this' ? 'Beat This! · ' : ''}右键片段 → 智能速度，可对齐首拍或应用曲速`);
    } catch (error) {
      if (generation === audioImportGeneration.current) setMessage(`检测曲速失败：${String(error)}`);
    } finally {
      finishAudioTask(generation);
    }
  }
  async function audioClipAction(clip: AudioClip, action: 'split' | 'split-at-playhead' | 'export-wav' | 'mute' | 'delete' | 'relink' | RegionChordAction | AudioTempoAction, preset?: StemSplitterPreset) {
    if (modalRef.current || !finishNumberDraft()) return;
    const current = projectRef.current.audioClips?.find(item => item.id === clip.id);
    if (!current) return;
    if (action === 'split-at-playhead') { splitAudioSelection(current); return; }
    if (action === 'export-wav') { await exportSelectedAudioRegions(current); return; }
    if (action === 'split' && selectedAudioClipsRef.current.has(clip.id) && selectedAudioClipsRef.current.size > 1) {
      setMessage('请选择一个音频片段进行分轨。');
      return;
    }
    const asset = projectRef.current.assets.find(item => item.id === current.assetId);
    if (action === 'relink') {
      try {
        if (asset?.audioFile && await window.desktop?.relinkAudioAsset?.(asset.audioFile)) {
          await engine.loadTimelineAudio(projectRef.current);
          setAudioPeaks(Object.fromEntries((projectRef.current.audioClips ?? []).map(c => [c.assetId, engine.audioClipPeaks(c.assetId)!])));
          setMessage('已校验并重新定位音频素材。');
        }
      } catch (error) { setMessage(String(error)); }
      return;
    }
    if (projectRef.current.tracks.find(t => t.id === current.trackId)?.locked) { setMessage('音频轨道已锁定。'); return; }
    if (action === 'detect-tempo' || action === 'align-tempo' || action === 'apply-tempo' || action === 'halve-tempo' || action === 'double-tempo') { await runClipTempo(current, action); return; }
    if (action === 'edit-chords' && regionChords(current)?.length && (!current.analysis || current.analysis.analysisPerformed === false)) {
      setChordEditTarget({ id: current.id, kind: 'audio', owner: projectRef.current });
      setModal('region-chords');
      return;
    }
    if (action === 'chords' || action === 'apply-chords' || action === 'drop-chords' || action === 'read-chords') {
      await runRegionChords(current, action);
      return;
    }
    stop();
    if (action === 'mute' || action === 'delete') {
      commit(action === 'mute' ? '切换音频片段静音' : '删除音频片段', p => {
        if (action === 'delete') p.audioClips = p.audioClips?.filter(c => c.id !== current.id);
        else { const c = p.audioClips?.find(c => c.id === current.id); if (c) c.muted = !c.muted; }
      });
      return;
    }
    if (audioTask.current) { setMessage('请等待当前音频任务结束。'); return; }
    audioAssistRevision.current = session.revision;
    setAudioTaskMode(action === 'split' ? 'split' : 'chords');
    setAudioTarget({ clip: current, projectId: projectRef.current.id, mode: action === 'split' ? 'split' : 'chords', preset });
    setModal('audio-assist');
  }
  async function runRegionChords(clip: AudioClip, action: 'chords' | 'apply-chords' | 'read-chords' | 'drop-chords') {
    if (audioTask.current || modalRef.current) { setMessage('请等待当前音频任务结束。'); return; }
    const before = projectRef.current;
    const ids = selectedAudioClipsRef.current.has(clip.id) ? selectedAudioClipsRef.current : new Set([clip.id]);
    const selected = (before.audioClips ?? []).filter(item => ids.has(item.id)).sort((a, b) => a.start - b.start);
    const cycle = action === 'drop-chords' && loop && cycleEnabled ? cycleRange : undefined;
    const clips = cycle ? selected.filter(item => item.start < cycle.end && audioClipEnd(before, item) > cycle.start) : selected;
    if (!clips.length) return;
    if (clips.some(item => before.tracks.find(t => t.id === item.trackId)?.locked)) { setMessage('所选音频轨道中有锁定轨道。'); return; }
    const toTrack = action === 'apply-chords' || action === 'drop-chords';
    const fromTrack = action === 'read-chords';
    const start = window.desktop?.startAudioAssist;
    const generation = ++audioImportGeneration.current;
    const results = new Map<string, AudioAssistResult>();
    try {
      for (const item of clips) {
        if (fromTrack || toTrack && regionChords(item)) continue;
        const asset = before.assets.find(a => a.id === item.assetId);
        if (!start || !asset || !asset.audioFile && !asset.data) throw new Error('请在桌面版中定位音频素材后分析。');
        stop();
        const id = uid();
        audioTask.current = id;
        setAudioImport({ id, name: item.name, message: '正在分析和弦…', kind: 'chords' });
        const result = await start({
          id, name: item.name, mode: 'chords',
          ...(asset.audioFile ? { sourceAsset: asset.audioFile } : { bytes: base64ToBytes(asset.data!) }),
          sourceRange: { offsetSeconds: item.offsetSeconds, durationSeconds: item.durationSeconds },
        });
        if (generation !== audioImportGeneration.current) return;
        validateAudioWorkspace(result.workspace, result.assets);
        if (result.workspace.analysisPerformed === false || result.workspace.stems.some(stem => stem.role !== 'original')) throw new Error('和弦分析结果无效。');
        results.set(item.id, result);
      }
      if (projectRef.current !== before) throw new Error('音频分析期间工程已更改，请重试。');
      commit(fromTrack ? '将和弦轨应用到片段' : toTrack ? '将片段和弦应用到和弦轨' : '分析片段和弦', p => {
        for (const item of clips) {
          const target = p.audioClips!.find(value => value.id === item.id)!;
          const result = results.get(item.id);
          if (result) {
            mergeAudioAssets(p, result.assets);
            target.analysis = result.workspace;
            delete target.chords;
            delete target.chordOriginSeconds;
          }
          if (toTrack) applyRegionChords(p, target, cycle);
          if (fromTrack) applyGlobalChords(p, target);
        }
      });
      if (toTrack) setShowChordTrack(true);
      setMessage(toTrack ? '已将所选片段的和弦应用到和弦轨。' : fromTrack ? '已将和弦轨的和弦应用到所选片段。' : '和弦已保存到所选音频片段。');
    } catch (error) {
      if (generation === audioImportGeneration.current) setMessage(String(error));
    } finally {
      finishAudioTask(generation);
    }
  }
  function midiChordAction(anchor: Region, action: RegionChordAction, explicitIds?: ReadonlySet<string>) {
    if (modalRef.current || !finishNumberDraft()) return;
    const before = projectRef.current;
    const ids = explicitIds ?? (action !== 'edit-chords' && selectedRegionsRef.current.has(anchor.id) ? selectedRegionsRef.current : new Set([anchor.id]));
    const cycle = action === 'drop-chords' && loop && cycleEnabled ? cycleRange : undefined;
    const regions = before.regions.filter(item => ids.has(item.id) && (!cycle || item.start < cycle.end && item.start + item.length > cycle.start))
      .sort((a, b) => a.start - b.start);
    const tracks = new Map(before.tracks.map(item => [item.id, item]));
    if (!regions.length) return;
    if (regions.some(item => tracks.get(item.trackId)?.locked)) { setMessage('所选 MIDI 片段中有锁定轨道。'); return; }
    if (action === 'edit-chords') {
      setChordEditTarget({ id: anchor.id, kind: 'midi', owner: before });
      setModal('region-chords');
      return;
    }
    const toTrack = action === 'apply-chords' || action === 'drop-chords';
    const fromTrack = action === 'read-chords';
    const patterns = new Map(before.patterns.map(item => [item.id, item]));
    try {
      const analyses = new Map(regions.flatMap(item => fromTrack || toTrack && item.chords ? [] : [[
        item.id, tracks.get(item.trackId)?.drumPresetId || tracks.get(item.trackId)?.midiChannel === 9
          ? [] : analyzeMidiRegionChords(patterns.get(item.patternId)!, item, before.ppq),
      ] as const]));
      commit(fromTrack ? '将和弦轨应用到 MIDI 片段' : toTrack ? '将 MIDI 片段和弦应用到和弦轨' : '分析 MIDI 片段和弦', p => {
        const targets = new Map(p.regions.map(item => [item.id, item]));
        for (const item of regions) {
          const target = targets.get(item.id)!;
          const result = analyses.get(item.id);
          if (result) target.chords = result;
          if (toTrack) applyMidiRegionChords(p, target, patterns.get(item.patternId)!.name, cycle);
          if (fromTrack) applyGlobalChordsToMidi(p, target);
        }
      });
      if (toTrack) setShowChordTrack(true);
      setMessage(toTrack ? '已将 MIDI 片段的和弦应用到和弦轨。' : fromTrack ? '已将和弦轨的和弦应用到 MIDI 片段。' : '和弦已保存到所选 MIDI 片段。');
    } catch (error) { setMessage(String(error)); }
  }
  function createGlobalChord(tick?: number) {
    if (modalRef.current || !finishNumberDraft()) return;
    const current = projectRef.current;
    const meter = createMeterMap(current);
    const start = tick ?? meter.snap(positionRef.current, preferences.snap ? current.ppq * 4 / preferences.snap : 1);
    const bar = meter.at(start);
    commit('添加全局和弦', p => insertGlobalChord(p, start, start + bar.barEnd - bar.barStart));
    if (projectRef.current === current) return;
    const group = projectRef.current.chordTrack?.find(item => item.start <= start && start < item.end);
    if (group) selectGlobalChord({ groupStart: group.start, chordStart: start });
  }
  function selectGlobalChord(position?: ChordTrackPosition) {
    selectAudioClips(new Set());
    setChordSelection(position && { documentKey: editorDocumentKey, position });
  }
  function clearGlobalChordOutside(event: React.SyntheticEvent) {
    if (chordSelection && event.target instanceof Element && !event.target.closest('[data-chord-track], [data-chord-menu], .menu-bar, .modal'))
      setChordSelection(undefined);
  }
  function removeGlobalChord(groupStart: number, chordStart: number) {
    if (modalRef.current || !finishNumberDraft()) return;
    commit('删除全局和弦', p => deleteGlobalChord(p, groupStart, chordStart));
    setChordSelection(undefined);
  }
  function changeChordGroup(owner: Project, groupStart: number, edit: ChordGroupEdit, tick: number) {
    if (modalRef.current || owner !== projectRef.current || !finishNumberDraft() || owner !== projectRef.current) return;
    const label = edit === 'move' ? '移动和弦组' : edit === 'copy' ? '复制和弦组' : '裁剪和弦组';
    commit(label, p => { editChordGroup(p, groupStart, edit, tick); });
  }
  function editGlobalChord(groupStart: number, chordStart: number) {
    if (modalRef.current || !finishNumberDraft()) return;
    const owner = projectRef.current;
    if (!owner.chordTrack?.find(group => group.start === groupStart)?.chords.some(chord => chord.start === chordStart)) return;
    setChordEditTarget({ kind: 'track', owner, groupStart, chordStart });
    setModal('region-chords');
  }
  function renderChordEditor() {
    const target = chordEditTarget;
    if (!target || projectRef.current !== target.owner) return null;
    const close = () => { setModal(null); setChordEditTarget(undefined); };
    if (target.kind === 'track') {
      const group = project.chordTrack?.find(item => item.start === target.groupStart);
      const chord = group?.chords.find(item => item.start === target.chordStart);
      if (!group || !chord) return null;
      return <RegionChordDialog title="编辑和弦" name={group.name} chords={[chord]} format={value => meterMap.format(value)}
        onClose={close} onApply={([name]) => {
          if (projectRef.current === target.owner) commit('编辑全局和弦', p => {
            renameGlobalChord(p, target, name);
          });
          close();
        }}/>;
    }
    const clip = target.kind === 'audio' ? project.audioClips?.find(item => item.id === target.id) : undefined;
    const region = target.kind === 'midi' ? project.regions.find(item => item.id === target.id) : undefined;
    const audioChords = clip ? regionChords(clip) : undefined;
    const chords = clip ? audioChords : region && midiRegionChords(region);
    if (!chords?.length) return null;
    const timing = createTempoMap(project);
    const position = (value: number) => meterMap.format(clip ? timing.tick(timing.seconds(clip.start) + value) : region!.start + value);
    return <RegionChordDialog name={clip?.name ?? project.patterns.find(item => item.id === region?.patternId)?.name ?? 'MIDI 片段'}
      chords={chords} format={position} onClose={close} onApply={labels => {
        if (projectRef.current === target.owner) commit('编辑片段和弦', p => {
          if (clip) {
            const current = p.audioClips!.find(item => item.id === clip.id)!;
            const names = new Map(audioChords?.map((chord, index) => [chord.id, labels[index]]));
            for (const chord of current.chords!) {
              const name = names.get(chord.id);
              if (name !== undefined) chord.name = name;
            }
          } else if (region) {
            const current = p.regions.find(item => item.id === region.id)!;
            let index = 0;
            for (const chord of current.chords!) {
              if (chord.end > current.offset && chord.start < current.offset + current.length) chord.name = labels[index++];
            }
          }
        });
        close();
      }}/>;
  }
  function applyTimelineAnalysis(workspace: AudioWorkspace, assets: Asset[], _applyTempo: boolean, selection?: StemSplitterSettings) {
    const target = audioTarget;
    if (!target || projectRef.current.id !== target.projectId) throw new Error('分析所属工程已更改，请重新选择片段。');
    let result: ReturnType<typeof appendStemResult> | undefined;
    stop();
    commit(target.mode === 'split' ? '分轨并建立音频组' : '编辑片段和弦', p => {
      const clip = p.audioClips?.find(item => item.id === target.clip.id);
      if (!clip || clip.assetId !== target.clip.assetId || clip.offsetSeconds !== target.clip.offsetSeconds
        || clip.durationSeconds !== target.clip.durationSeconds || p.tracks.find(t => t.id === clip.trackId)?.locked) throw new Error('源音频片段已改变。');
      if (target.mode === 'split') result = appendStemResult(p, { workspace, assets }, clip.start, clip.id);
      else { mergeAudioAssets(p, assets); clip.analysis = workspace; delete clip.chords; delete clip.chordOriginSeconds; }
    });
    if (selection) stemSelections.current.set(projectRef.current.id, selection);
    setModal(null);
    setAudioTarget(undefined);
    selectStemResult(result);
    setMessage(result ? '已在原轨下创建分轨组，并静音原片段。' : '片段和弦已保存。');
  }
  function selectStemResult(result?: ReturnType<typeof appendStemResult>) {
    if (!result) return;
    selectAudioClips(new Set(result.clips.map(clip => clip.id)), result.clips.at(-1)?.id);
    setSelectedTrack(result.group.id);
    setInstrumentFilter('');
  }
  function openAudioAssist(mode: 'split' | 'chords' = 'chords', useSelection = true) {
    if (modalRef.current || !finishNumberDraft()) return;
    if (audioTask.current) { setMessage('请等待当前音频任务结束。'); return; }
    const clip = useSelection ? projectRef.current.audioClips?.find(item => item.id === primaryAudioClip) : undefined;
    if (clip) { void audioClipAction(clip, mode); return; }
    const midi = useSelection && mode === 'chords' && focus === 'arrangement' ? projectRef.current.regions.find(item => item.id === selectedRegion) : undefined;
    if (midi) { midiChordAction(midi, 'chords'); return; }
    stop();
    audioAssistRevision.current = session.revision;
    setAudioTaskMode(mode); setAudioTarget(undefined); setModal('audio-assist');
  }
  function runStemPreset(preset: StemSplitterPreset) {
    if (focus !== 'arrangement' || modalRef.current) return;
    const selected = selectedAudioClipsRef.current;
    const clip = selected.size === 1 && projectRef.current.audioClips?.find(item => selected.has(item.id));
    if (!clip) { setMessage('请选择一个音频片段进行分轨。'); return; }
    if (!window.desktop?.startAudioAssist) { setMessage('分轨需要 NeoNBS 桌面版。'); return; }
    void audioClipAction(clip, 'split', preset);
  }
  function applyAudioAssist(workspace: AudioWorkspace, assets: Asset[], applyTempo: boolean, selection?: StemSplitterSettings) {
    if (audioTaskMode === 'split') {
      stop();
      let result: ReturnType<typeof appendStemResult> | undefined;
      commit('添加音频分轨', p => { result = appendStemResult(p, { workspace, assets }, playhead); });
      selectStemResult(result);
      if (selection) stemSelections.current.set(projectRef.current.id, selection);
      setModal(null); setMessage('已添加分轨组，并静音原片段。');
      return;
    }
    try {
      const next = applyAudioWorkspace(projectRef.current, workspace, assets, applyTempo);
      stop(); commit('应用音频辅助分析', p => { p.audioWorkspace = next.audioWorkspace; p.assets = next.assets; p.tempos = next.tempos; });
      setModal(null); setMessage(`已保存音频分析 · ${workspace.stems.length} 条音频 · ${applyTempo ? '已应用固定速度' : '工程速度保持不变'}`);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); throw error; }
  }
  function openSampleReplacement(scope: 'track' | 'notes') {
    if (!track || track.kind === 'audio' || track.locked || !finishNumberDraft()) return;
    const target: SampleReplacementTarget = { scope, instrumentId: scope === 'track' ? track.instrumentId : firstNote?.instrumentId ?? track.instrumentId, trackId: track.id, noteIds: scope === 'notes' ? [...selectedNotes] : [], patternId: pattern?.id, regionId: region?.id };
    try { inspectSampleReplacement(projectRef.current, target); setSampleReplacement(target); setModal('sample-replace'); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  }
  async function locateSample(shared = false) {
    const target = sampleReplacement;
    if (!target || sampleReplacing) return;
    if (!window.desktop) { setMessage('定位自定义采样请使用桌面程序。'); return; }
    const snapshot = projectRef.current;
    setSampleReplacing(true);
    try {
      inspectSampleReplacement(snapshot, target);
      const file = await window.desktop.openFile('sample'); if (!file) return;
      const decoder = new AudioContext();
      try { await decoder.decodeAudioData(Uint8Array.from(file.bytes).buffer); } finally { await decoder.close(); }
      if (snapshot !== projectRef.current || modalRef.current !== 'sample-replace') throw new Error('采样目标已更改，未替换任何采样。');
      const asset: Asset = { id: uid(), name: file.name, mime: `audio/${file.name.split('.').at(-1)}`, data: bytesToBase64(file.bytes) };
      let result: ReturnType<typeof applySampleReplacement> | undefined;
      commit(shared ? '替换工程共享乐器采样' : '替换局部独立采样', p => { result = applySampleReplacement(p, target, asset, shared); });
      if (result?.noteIds) setSelectedNotes(new Set(result.noteIds));
      auditionCache.current.clear();
      await engine.loadProjectSamples(projectRef.current); setModal(null); setSampleReplacement(undefined);
      setMessage(shared ? `已替换共享音色采样 ${file.name} · 全工程引用共同更新，可撤销` : `已载入独立采样 ${file.name} · 仅修改指定${target.scope === 'track' ? '轨道默认音色' : '所选音符'}，可撤销`);
    } catch (error) { setMessage(`采样替换未完成：${String(error)}`); }
    finally { setSampleReplacing(false); }
  }
  const midiDown = useRef<(key: string, pitch: number, velocity: number) => void>(() => {}), midiUp = useRef<(key: string) => void>(() => {});
  midiDown.current = (key, pitch, velocity) => {
    if (hubVisible.current) return;
    if (keysHeld.current.has(key) || !region || !pattern) return;
    const p = projectRef.current, target = p.regions.find(r => r.id === region.id);
    if (!target) return;
    const press = beginRecordedPress(p, target, pitch, velocity, positionRef.current, engine.position(), recordingRef.current && !multi?.primary.locked, preferences.snap, preferences.noteLength, editorDocumentKey);
    if (!press) return;
    keysHeld.current.set(key, press);
    setHasHeldRecording([...keysHeld.current.values()].some(item => item.capture));
    if (!press.capture && recordingRef.current) setMessage(p.tracks.find(item => item.id === target.trackId)?.locked ? '所选轨道已锁定，本次只试听。解锁后可录入。' : '播放线在所选片段范围外，本次只试听。选择覆盖当前位置的片段后可录入。');
    void audition(pitch, { ...newNote(0, pitch, Math.max(1, Math.round(press.duration))), velocity }, press.absoluteTick);
  };
  finishHeld.current = (keys = [...keysHeld.current.keys()]) => {
    const p = projectRef.current, position = engine.position();
    let canceled = false;
    const notes = keys.flatMap(key => { const press = keysHeld.current.get(key); keysHeld.current.delete(key); const result = press && finishRecordedPress(p, press, position, editorDocumentKey); if (press?.capture && !result) canceled = true; return result ? [{ ...result, press }] : []; });
    setHasHeldRecording([...keysHeld.current.values()].some(press => press.capture));
    if (canceled) setMessage('录入目标已移动、裁剪、锁定或切换，本次按下中的音符已取消，请重新录入。');
    if (!notes.length) return;
    if (p.patterns.reduce((count, item) => count + item.notes.length, notes.length) > 2000000) { setMessage('录入后的音符超过 200 万个，本次录入已取消，请先拆分工程。'); return; }
    // Our own source growth must not cancel other keys in the same chord.
    const continuing = [...keysHeld.current.entries()].filter(([, press]) => finishRecordedPress(p, press, position, editorDocumentKey));
    commit('录入音符', next => {
      for (const { note, press } of notes) {
        const pt = next.patterns.find(item => item.id === press.patternId)!, r = next.regions.find(item => item.id === press.regionId)!;
        const saved = savedSnapshot.current?.patterns.find(item => item.id === press.patternId), index = saved?.notes.findIndex(item => item.id === note.id) ?? -1;
        let before = -1;
        // A saved chord retains its checkpoint order even when keys release in reverse.
        if (saved && index >= 0) {
          const present = new Map(pt.notes.map((item, at) => [item.id, at]));
          for (let i = index + 1; i < saved.notes.length; i++) { const at = present.get(saved.notes[i].id); if (at !== undefined) { before = at; break; } }
        }
        if (before < 0) pt.notes.push(note); else pt.notes.splice(before, 0, note);
        if (!r.loop) growEditedPattern(next, r, pt, note.tick + 1);
      }
    }, true);
    for (const [key, press] of continuing) {
      const r = projectRef.current.regions.find(item => item.id === press.regionId)!;
      if (r.length !== press.regionState.length) keysHeld.current.set(key, { ...press, regionState: { ...press.regionState, length: r.length } });
    }
    if (savedSnapshot.current && notes.some(({ note, press }) => savedSnapshot.current?.patterns.find(item => item.id === press.patternId)?.notes.some(item => item.id === note.id)) && recordingProjectsEqual(projectRef.current, savedSnapshot.current)) {
      savedSnapshot.current = projectRef.current; setDirty(false);
      const id = projectRef.current.id;
      try {
        if (window.desktop) void window.desktop.clearRecovery(id).catch(error => setMessage(`工程已保存，但恢复副本未能清理：${String(error)}`));
        else localStorage.removeItem('nbsx-recovery');
        setRecovery(current => current?.projectId === id ? null : current);
      } catch (error) { setMessage(`工程已保存，但恢复副本未能清理：${String(error)}`); }
    }
    const stepNotes = notes.filter(item => !item.press.live);
    if (stepNotes.length) { positionRef.current = Math.max(positionRef.current, ...stepNotes.map(item => item.caret)); setPlayhead(positionRef.current); }
  };
  midiUp.current = key => finishHeld.current([key]);
  function toggleRecord() {
    if (recordingRef.current) { finishHeld.current(); recordingRef.current = false; setRecording(false); return; }
    recordingRef.current = true; setRecording(true);
  }
  useEffect(() => {
    if (!recording) return;
    let canceled = false, access: MIDIAccess | undefined;
    const connected = new Map<MIDIInput, (event: MIDIMessageEvent) => void>();
    const connect = () => {
      if (!access || canceled) return;
      for (const [input, listener] of connected) if (input.state === 'disconnected') { if (input.onmidimessage === listener) input.onmidimessage = null; connected.delete(input); finishHeld.current([...keysHeld.current.keys()].filter(key => key.startsWith(`midi:${input.id}:`))); }
      for (const input of access.inputs.values()) if (input.state === 'connected' && !connected.has(input)) {
        const listener = (event: MIDIMessageEvent) => { const [status, note, velocity] = event.data ?? []; const key = `midi:${input.id}:${status & 15}:${note}`; if ((status & 0xf0) === 0x90 && velocity > 0) midiDown.current(key, note, velocity / 127); else if ((status & 0xf0) === 0x80 || (status & 0xf0) === 0x90 && velocity === 0) midiUp.current(key); };
        input.onmidimessage = listener; connected.set(input, listener);
      }
    };
    if (!navigator.requestMIDIAccess) setMessage('电脑键盘录入已启用；此环境不支持外部 MIDI 设备。');
    else void navigator.requestMIDIAccess().then(result => { if (canceled) return; access = result; connect(); access.onstatechange = connect; setMessage(`录入已启用 · ${access.inputs.size} 个 MIDI 输入 · 也可使用电脑键盘 Z–M`); }).catch(() => { if (!canceled) setMessage('电脑键盘录入已启用；外部 MIDI 访问未获准。'); });
    return () => { canceled = true; if (access?.onstatechange === connect) access.onstatechange = null; for (const [input, listener] of connected) if (input.onmidimessage === listener) input.onmidimessage = null; };
  }, [recording]);
  useEffect(() => { const blur = () => finishHeld.current(); window.addEventListener('blur', blur); return () => { window.removeEventListener('blur', blur); keysHeld.current.clear(); }; }, []);
  commands.current = {
    ...Object.fromEntries(STEM_SPLITTER_PRESET_IDS.map(preset => [`stem-preset-${preset}`, () => runStemPreset(preset)])),
    'import-nbs-grid': () => void chooseNbsGrid(),
    'import-audio-region': () => void chooseArrangementAudio(),
    'export-audio-regions': () => void exportSelectedAudioRegions(),
    'command-palette': () => {setCommandExample('');setModal('commands');},
    'search-track': () => {if(!recordingRef.current && finishNumberDraft())setModal('search-track');},
    'edit-time-range': openRangeEdit,
    'drum-steps': openDrumSteps,
    'cycle-selection': ()=>setSelectionCycle(focus==='piano'?'notes':'clips','exact'),
    'cycle-selection-bars': ()=>setSelectionCycle(focus==='piano'?'notes':'clips','bars'),
    'note-shape': openNoteShape,
    'audition-phrase': openPhraseAudition,
    'select-cycle-notes': selectCycleNotes,
    'note-filter': openNoteFilter,
    'note-events': openNoteEvents,
    'extract-voice': openVoiceExtract,
    'unlink-source': ()=>openSourceEdit('unlink'),
    'expand-loop': ()=>openSourceEdit('expand'),
    'mute-notes': ()=>toggleNoteMute(),
    'select-muted-regions': ()=>selectMutedRegions(),
    'mute-regions': ()=>toggleRegionMute(),
    'repeat-notes': openNoteRepeat,
    'repeat-regions': openRegionRepeat,
    'transpose-regions': openRegionTranspose,
    'join-regions': openRegionJoin,
    'project-hub': showProjectHub, 'open-demo': () => void newProject(true),
    play: () => void togglePlay(), new: () => void newProject(), open: () => void open(), save: () => void save(), 'save-as': () => void save(true), 'original-midi': () => void saveOriginalMidi(), undo, redo,
    duplicate, 'split-region': splitSelectedRegions, 'add-track': addTrack, 'add-drum-track': addDrumTrack, 'track-up': () => moveCurrentTrack(-1), 'track-down': () => moveCurrentTrack(1), 'delete-track': deleteCurrentTrack, draw: () => setTool('draw'), select: () => setTool('select'), erase: () => setTool('erase'), mixer: () => setPrefs({ showMixer: !preferences.showMixer }),
    'piano-fit-all': () => { if (pattern) setPianoViewRequest(value => ({ id: (value?.id ?? 0) + 1, mode: 'all' })); },
    'piano-fit-selection': () => { if (multi ? selectedNotes.size : selected.length) setPianoViewRequest(value => ({ id: (value?.id ?? 0) + 1, mode: 'selection' })); },
    diagnostics: () => { void window.desktop?.exportDiagnostics?.().then(result => { if (result.status === 'saved') setMessage(`已导出诊断包 · ${result.records ?? 0} 条记录 · 请检查后自行发送`); else if (result.status === 'failed') setMessage('诊断包未保存，请换一个位置重试。'); }).catch(() => setMessage('诊断包未保存，请换一个位置重试。')); },
    'logs-folder': () => { void window.desktop?.openLogsFolder?.().catch(() => setMessage('日志目录暂时不可用，仍可尝试导出诊断包。')); },
    export: () => openExport(), settings: () => setModal('settings'), timing: () => { if (playbackMode === 'native-compare') stop(); else finishHeld.current(); setModal('timing'); },
    'save-close': () => { if (!finishNumberDraft()) return; stop(); void save().then(async saved => { if (saved && window.desktop) { await window.desktop.notifyDirty(false); await window.desktop.closeAfterSave(); } }); },
    'save-quit': () => { if (!finishNumberDraft()) return; stop(); void save().then(async saved => { if (saved && window.desktop) { await window.desktop.notifyDirty(false); await window.desktop.closeAfterSave(true); } }); },
    copy: copySelection, paste: pasteSelection, cut: cutSelection, delete: deleteSelection,
    'select-all': selectAllInEditor,
    library: () => setPrefs({ showLibrary: !preferences.showLibrary }), inspector: () => setPrefs({ showInspector: !preferences.showInspector }),
    help: () => setModal('help'), reference: () => void importReference(), 'audio-assist': () => openAudioAssist('chords', false), 'audio-split': () => openAudioAssist('split'), 'chord-track': () => setShowChordTrack(show => !show), stop: () => { stop(); seek(0); }, loop: toggleLoop, 'clear-cycle': clearCycle, record: toggleRecord, metronome: () => setPrefs({ metronome: !preferences.metronome }),
    'previous-bar': () => { const position = meterMap.at(playhead); seek(Math.max(0, playhead > position.barStart ? position.barStart : meterMap.barTick(position.bar - 1))); },
    'next-bar': () => seek(meterMap.at(playhead).barEnd),
    'recover-project': restoreRecovery, 'discard-recovery': () => void discardRecovery(),
    recovery: () => { if (recovery) setModal('recovery'); else setMessage('当前没有待恢复的工程。'); },
    quantize: quantizeNoteSelection,
    'nudge-left': () => nudgeNoteSelection(-1), 'nudge-right': () => nudgeNoteSelection(1),
    'nudge-beat-left': () => nudgeNoteSelection(-1, true), 'nudge-beat-right': () => nudgeNoteSelection(1, true),
    ...Object.fromEntries([['transpose-up', 1], ['transpose-down', -1], ['transpose-octave-up', 12], ['transpose-octave-down', -12]].map(([command, delta]) => [command, () => moveNoteSelection(0, Number(delta))])),
  };
  const noCycleSelection=recording || !(focus==='piano' ? selectedNotes.size : selectedRegions.size || selectedAudioClips.size);
  const bindings = useMemo(() => inspectShortcuts(preferences.preset, preferences.shortcuts, shortcutPlatform).effective, [preferences.preset, preferences.shortcuts]);
  const openBytesRef = useRef(openBytes); openBytesRef.current = openBytes;
  const menus: StudioMenu[] = [
    { label: '文件', items: [{ label: '最近工程…', command: 'project-hub' }, { label: '新建工程', command: 'new', shortcut: 'Ctrl+N' }, { label: '打开 / 导入…', command: 'open', shortcut: 'Ctrl+O' }, { label: '按网格导入 NBS…', command: 'import-nbs-grid', disabled: recording }, { label: '导入音频文件…', command: 'import-audio-region', disabled: !window.desktop?.chooseAudioAssistInput }, { label: '保存工程', command: 'save', shortcut: 'Ctrl+S' }, { label: '另存为…', command: 'save-as', shortcut: 'Ctrl+Shift+S' }, { label: '另存原始 MIDI…', command: 'original-midi', disabled: !project.midi }, { label: '检查恢复副本…', command: 'recovery', disabled: !recovery }, { label: '音频分轨…', command: 'audio-split', separatorBefore: true }, { label: '和弦与速度分析…', command: 'audio-assist' }, { label: '导入参考音频…', command: 'reference' }, { label: '导出 NBS / MIDI / 音频…', command: 'export' }, { label: '导出所选音频片段为 WAV…', command: 'export-audio-regions', disabled: !selectedAudioClips.size || !window.desktop?.exportAudioRegions }] },
    { label: '编辑', items: [{ label: '撤销', command: 'undo', shortcut: bindings.undo, disabled: !history.current.length }, { label: '重做', command: 'redo', shortcut: bindings.redo, disabled: !future.current.length }, { label: focus === 'arrangement' ? '复制片段' : '复制音符', command: 'copy', shortcut: 'Ctrl+C', separatorBefore: true, disabled: focus === 'arrangement' ? selectedAudioClips.size ? !!audioCopyIssue : !!regionCopyIssue : selectedRegions.size > 1 ? !canEditSelection : !canCopyNotes(focus, track, selected) }, { label: focus === 'arrangement' ? '剪切片段' : '剪切音符', command: 'cut', shortcut: 'Ctrl+X', disabled: focus === 'arrangement' ? selectedAudioClips.size ? !!audioSelectionIssue : !!regionGroupIssue : selectedRegions.size > 1 ? !canEditSelection : !canCutNotes(focus, track, selected) }, { label: focus === 'arrangement' ? '粘贴片段' : '粘贴音符', command: 'paste', shortcut: 'Ctrl+V', disabled: focus === 'arrangement' ? !canPasteRegionSelection : lastClipboardKind.current !== 'notes' || !canPasteNotes(track, pattern, clipboard.current?.notes ?? []) }, { label: '独立复制', command: 'duplicate', shortcut: bindings.duplicate, disabled: focus === 'piano' ? !canEditSelection : selectedAudioClips.size ? !!audioSelectionIssue : !!regionGroupIssue }, ...(focus==='arrangement' ? [
      { label: '片段统一移调…', command: 'transpose-regions', shortcut: bindings['transpose-regions'], disabled: !selectedRegions.size || !!selectedAudioClips.size || recording },
      { label: '选中可见的静音 MIDI 片段', command: 'select-muted-regions', shortcut: bindings['select-muted-regions'], disabled: recording },
      { label: selectedRegionGeometry.length && selectedRegionGeometry.every(r=>r.muted) ? '取消所选片段静音' : '静音所选片段', command: 'mute-regions', shortcut: bindings['mute-regions'], disabled: !selectedRegions.size || !!selectedAudioClips.size || recording },
      { label: '多次重复片段…', command: 'repeat-regions', shortcut: bindings['repeat-regions'], disabled: !selectedRegions.size || !!selectedAudioClips.size || recording },
      { label: '按轨合并片段…', command: 'join-regions', shortcut: bindings['join-regions'], disabled: selectedRegions.size<2 || !!selectedAudioClips.size || recording },
      { label: '原位解除共享…', command: 'unlink-source', shortcut: bindings['unlink-source'], disabled: !selectedRegions.size || !!selectedAudioClips.size || recording },
      { label: '展开片段循环…', command: 'expand-loop', shortcut: bindings['expand-loop'], disabled: !selectedRegions.size || !!selectedAudioClips.size || recording },
    ] : []), { label: '在播放头拆分片段', command: 'split-region', shortcut: bindings['split-region'], disabled: !!(selectedAudioClips.size ? audioSplitIssue : regionSplitIssue) }, { label: focus === 'arrangement' ? track?.kind === 'audio' ? '全选可见音频片段' : '全选可见音符片段' : '全选音符', command: 'select-all', shortcut: 'Ctrl+A', disabled: focus === 'arrangement' ? track?.kind === 'audio' ? !project.audioClips?.some(clip=>arrangementVisibility.editable.has(clip.trackId)) : !visibleRegionIds.size : !pattern }, { label: '删除所选', command: 'delete', shortcut: 'Delete', disabled: selectedGlobalChord ? false : focus === 'piano' ? !canEditSelection : selectedAudioClips.size ? !!audioSelectionIssue : !!regionGroupIssue }, { label: '编排循环区段…', command: 'edit-time-range', shortcut: bindings['edit-time-range'], separatorBefore: true, disabled: recording }, { label: '量化所选音符', command: 'quantize', shortcut: bindings.quantize, separatorBefore: true, disabled: !canEditSelection }, { label: '多次重复音符…', command: 'repeat-notes', shortcut: bindings['repeat-notes'], disabled: !canEditSelection || recording },
    { label: '按条件选择音符…', command: 'note-filter', shortcut: bindings['note-filter'], disabled: focus !== 'piano' || !pattern || recording },
      ...(focus==='piano' && cycleRange ? [{ label: '选中循环区内起音', command: 'select-cycle-notes', shortcut: bindings['select-cycle-notes'], disabled: !pattern || recording }] : []),
      ...(focus==='piano' ? [{ label: '切换所选音符静音', command: 'mute-notes', shortcut: bindings['mute-notes'], disabled: !canEditSelection || recording }] : []),
      ...(focus==='piano' ? [{ label: '所选音符统一移调…', command: 'transpose-regions', shortcut: bindings['transpose-regions'], disabled: !canEditSelection || !!selectedAudioClips.size || recording }] : []),
      { label: '所选音符分轨…', command: 'extract-voice', shortcut: bindings['extract-voice'], disabled: !canEditSelection || recording }, { label: '音符整形…', command: 'note-shape', shortcut: bindings['note-shape'], disabled: !canEditSelection || recording }] },
    { label: '视图', items: [{ label: '命令面板…', command: 'command-palette', shortcut: bindings['command-palette'] }, { label: '音色库', command: 'library', checked: preferences.showLibrary }, { label: '检查器', command: 'inspector', checked: preferences.showInspector }, { label: '混音器', command: 'mixer', checked: preferences.showMixer, shortcut: bindings.mixer }, { label: '和弦轨', command: 'chord-track', checked: showChordTrack, shortcut: bindings['chord-track'] }, { label: '音符事件表…', command: 'note-events', shortcut: bindings['note-events'], separatorBefore: true, disabled: focus !== 'piano' || !pattern || recording }, { label: '显示全部音符', command: 'piano-fit-all', disabled: !pattern }, { label: '显示所选音符', command: 'piano-fit-selection', disabled: multi ? !selectedNotes.size : !selected.length }] },
    { label: '轨道', items: [{ label: '添加轨道', command: 'add-track' }, { label: '添加鼓组轨道', command: 'add-drum-track' }, { label: '鼓组步进…', command: 'drum-steps', shortcut: bindings['drum-steps'], disabled: recording }, { label: '上移当前轨道', command: 'track-up', shortcut: bindings['track-up'], disabled: !!trackManagement.upIssue }, { label: '下移当前轨道', command: 'track-down', shortcut: bindings['track-down'], disabled: !!trackManagement.downIssue }, { label: '删除当前轨道', command: 'delete-track', shortcut: bindings['delete-track'], disabled: !!trackManagement.deleteIssue }, { label: '搜索并选择轨道…', command: 'search-track', shortcut: bindings['search-track'], separatorBefore: true, disabled: recording }] },
    { label: '播放', items: [{ label: playing ? '暂停' : '播放', command: 'play', shortcut: bindings.play }, { label: '停止并回到起点', command: 'stop' }, { label: '上一小节', command: 'previous-bar', separatorBefore: true }, { label: '下一小节', command: 'next-bar' }, { label: '速度与拍号…', command: 'timing' }, { label: '循环播放工程', command: 'loop', checked: loop, separatorBefore: true },
      { label: '试听所选乐句…', command: 'audition-phrase', shortcut: bindings['audition-phrase'],
        disabled: noCycleSelection || (focus!=='piano' && !!selectedAudioClips.size) },
      { label: focus==='piano' ? '按所选音符循环' : '按所选片段循环', command: 'cycle-selection', shortcut: bindings['cycle-selection'], disabled: noCycleSelection },
      { label: '按所在小节循环', command: 'cycle-selection-bars', shortcut: bindings['cycle-selection-bars'], disabled: noCycleSelection },
      { label: '清除循环范围', command: 'clear-cycle', disabled: !cycleRange }, { label: '节拍器', command: 'metronome', checked: preferences.metronome === true, shortcut: bindings.metronome }, { label: '录入 MIDI / 电脑键盘', command: 'record', checked: recording }] },
    { label: '设置', command: 'settings' }, { label: '帮助', items: [{ label: '打开示例工程 · 欢乐颂', command: 'open-demo' }, { label: '操作与工程提示', command: 'help' }, { label: '导出诊断包…', command: 'diagnostics', separatorBefore: true, disabled: !window.desktop?.exportDiagnostics }, { label: '打开日志文件夹', command: 'logs-folder', disabled: !window.desktop?.openLogsFolder }] },
  ];
  for (const menu of menus) for (const item of menu.items ?? []) if (item.shortcut) item.shortcut = displayShortcut(item.shortcut, shortcutPlatform);
  const keyboardActions = useRef({ resolveProjectReplacement, cancelFlpImport, closeNbsGrid, deleteCurrentTrack });
  keyboardActions.current = { resolveProjectReplacement, cancelFlpImport, closeNbsGrid, deleteCurrentTrack };
  useEffect(() => {
    const onSpaceDown = (event: KeyboardEvent) => {
      if (isShortcutInput(event.target)) return;
      if (event.composedPath?.().some(node => node instanceof Element && node.matches('.agent-activity-panel, .agent-indicator'))) return;
      if (showHub) return;
      if (modal === 'unsaved' || modal === 'sample-replace') { if (isTransportSpace(event)) { event.preventDefault(); event.stopPropagation(); } return; }
      if (modal || !isTransportSpace(event)) return;
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) commands.current.play?.();
    };
    const onSpaceUp = (event: KeyboardEvent) => {
      if (isShortcutInput(event.target)) return;
      if (event.composedPath?.().some(node => node instanceof Element && node.matches('.agent-activity-panel, .agent-indicator'))) return;
      if (showHub) return;
      if (modal === 'unsaved' || modal === 'sample-replace') { if (isTransportSpace(event)) { event.preventDefault(); event.stopPropagation(); } return; }
      if (modal || !isTransportSpace(event)) return;
      event.preventDefault(); event.stopPropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.getModifierState('AltGraph')) return;
      if (event.key === 'Escape') { if (modal) event.preventDefault(); if (modal === 'unsaved') { void keyboardActions.current.resolveProjectReplacement('cancel'); return; } if (modal === 'flp-import') keyboardActions.current.cancelFlpImport(); else if (modal==='nbs-grid') keyboardActions.current.closeNbsGrid(); else setModal(null); return; }
      if (isShortcutInput(event.target)) return;
      if (modal) return;
      if (showHub) {
        const command = commandForShortcut(shortcutForEvent(event, shortcutPlatform), bindings, shortcutPlatform);
        if (command === 'open' || command === 'new') { event.preventDefault(); if (!event.repeat) commands.current[command]?.(); }
        return;
      }
      const target = event.target as Element | null;
      if (target?.closest?.('button,a[href],[role="button"],[role^="menuitem"],[role="slider"],[role="scrollbar"]') && [' ', 'Space', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
      const key = event.key.toUpperCase(), chord = shortcutForEvent(event, shortcutPlatform);
      const playingKey = 'ZSXDCVGBHNJM'.indexOf(key);
      if ((keyboardEnabled || recording) && playingKey >= 0 && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); if (!event.repeat) midiDown.current(`keyboard:${playingKey}`, 60 + playingKey, .8); return; }
      const command = commandForShortcut(chord, bindings, shortcutPlatform);
      if (!command && event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
        const tab = studioRoot.current?.querySelector<HTMLButtonElement>('.workspace-view-bar [aria-keyshortcuts]');
        if (tab && selectedRegionsRef.current.size) { event.preventDefault(); if (!event.repeat) tab.click(); }
        return;
      }
      if ((command==='delete'||command==='delete-track')&&target?.closest?.('[data-folder-row]')) {
        event.preventDefault();return;
      }
      if(command==='delete'||command==='delete-track'){
        const header=target?.closest<HTMLElement>('[data-testid="track-header"]');
        if(header){
          event.preventDefault();
          if(command==='delete-track'&&!event.repeat&&header.dataset.trackKeyboardDelete==='true'&&
            (target===header||target?.classList.contains('track-name-button')))keyboardActions.current.deleteCurrentTrack(header.dataset.trackId);
          return;
        }
        if(command==='delete-track')return;
      }
      if (command) { event.preventDefault(); if (!event.repeat || command === 'delete' || command.startsWith('transpose-') || command.startsWith('nudge-')) commands.current[command]?.(); }
    };
    const onKeyUp = (event: KeyboardEvent) => { const index = 'ZSXDCVGBHNJM'.indexOf(event.key.toUpperCase()); if (index >= 0) midiUp.current(`keyboard:${index}`); };
    window.addEventListener('keydown', onSpaceDown, true); window.addEventListener('keyup', onSpaceUp, true);
    window.addEventListener('keydown', onKeyDown); window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onSpaceDown, true); window.removeEventListener('keyup', onSpaceUp, true);
      window.removeEventListener('keydown', onKeyDown); window.removeEventListener('keyup', onKeyUp);
    };
  }, [bindings, shortcutPlatform, modal, showHub, keyboardEnabled, recording, setModal]);
  useEffect(() => { const timer = setInterval(() => { const levels = engine.meterLevels(); if (!engine.playing) signalLogged.current = false; else if (!signalLogged.current && levels.master > 0) { signalLogged.current = true; recordDiagnostic({ level: 'info', event: 'audio.output.signal', fields: { peak: +levels.master.toFixed(5), signalTracks: Object.values(levels.tracks).filter(value => value > 0).length } }); } setMeters(previous => Object.keys(previous).length === Object.keys(levels.tracks).length && Object.keys(levels.tracks).every(key => Math.abs((previous[key] ?? 0) - levels.tracks[key]) < .003) ? previous : levels.tracks); setStereoMeters(previous => {
      const next = levels.stereo ?? [0,0];
      return previous[0] === next[0] && previous[1] === next[1] ? previous : next;
    }); setMasterMeter(previous => Math.abs(previous - levels.master) < .003 ? previous : levels.master); }, 100); return () => clearInterval(timer); }, [engine]);
  const loadedProjectSamples = useRef<{ projectId: string; samples: { id: string; data?: string }[] } | undefined>(undefined);
  useEffect(() => {
    const samples = project.instruments.map(instrument => ({ id: instrument.id, data: project.assets.find(asset => asset.id === instrument.assetId)?.data }));
    const previous = loadedProjectSamples.current;
    if (previous?.projectId === project.id && previous.samples.length === samples.length && samples.every((sample, index) => sample.id === previous.samples[index].id && sample.data === previous.samples[index].data)) return;
    loadedProjectSamples.current = { projectId: project.id, samples };
    const snapshot = project;
    void engine.loadProjectSamples(snapshot).catch(error => { if (projectRef.current === snapshot) setMessage(`工程采样加载失败：${String(error)}`); });
  }, [project.id, project.instruments, project.assets]);
  useEffect(() => {
    if (!engine.playing) return;
    updateRealtimeProject(project);
  }, [engine, project]);

  const cycleSignature = JSON.stringify(project.cycle ?? null);
  const appliedCycleSignature = useRef(cycleSignature);
  useEffect(() => {
    if (appliedCycleSignature.current === cycleSignature) return;
    appliedCycleSignature.current = cycleSignature;
    const enabled = !!project.cycle?.enabled;
    setLoop(enabled);
    if (!engine.playing) return;
    positionRef.current = engine.position()?.tick ?? positionRef.current;
    stop();
    void togglePlay(enabled, true, enabled ? { start: project.cycle!.start, end: project.cycle!.end } : null);
  }, [cycleSignature]);
  useEffect(() => { engine.setMetronome(preferences.metronome === true); }, [engine, preferences.metronome]);
  useEffect(() => { try { localStorage.setItem('nbsx-preferences', JSON.stringify(preferences)); } catch { /* Preferences remain usable for this session. */ } }, [preferences]);
  useEffect(() => { void window.desktop?.notifyDirty(unsaved); }, [unsaved]);
  useEffect(() => {
    engine.onPosition = tick => { positionRef.current = tick; setPlayhead(tick); }; engine.onEnded = () => { finishHeld.current(); setPlaying(false); };
    engine.onPlaybackError = message => setMessage(message);
    engine.onContextState = contextState => recordDiagnostic({ level: 'info', event: 'audio.context', fields: { contextState } });
    let canceled = false;
    void ensurePreviewSamples().catch(error => { if (!canceled) setMessage(`默认音色加载失败：${String(error)}`); });
    if (window.desktop) {
      void discover(false, true);
      void window.desktop.recover().then(result => { if (result && !canceled) { setRecovery(result); setModal('recovery'); } }).catch(error => { if (!canceled) setMessage(`恢复副本读取失败：${String(error)}`); });
    } else { const cached = localStorage.getItem('nbsx-recovery'); if (cached) { setRecovery({ name: '恢复的工程.nbsx', bytes: base64ToBytes(cached) }); setModal('recovery'); } }
    const off = window.desktop?.onMenu(command => {
      const editing = isShortcutInput(document.activeElement);
      if (editing && textEditingCommands.has(command)) { document.execCommand(command === 'select-all' ? 'selectAll' : command); return; }
      if (hubVisible.current && !['new', 'open', 'project-hub', 'save-close', 'save-quit', 'recover-project', 'discard-recovery'].includes(command)) return;
      const activeModal = modalRef.current;
      const recoveryAction = activeModal === 'recovery' && (command === 'recover-project' || command === 'discard-recovery');
      if (activeModal && command !== 'save-close' && command !== 'save-quit' && !recoveryAction) return;
      if (editing && (Object.hasOwn(SHORTCUT_COMMANDS, command) || command.startsWith('transpose-') || command.startsWith('nudge-'))) return;
      commands.current[command]?.();
    });
    const offOpen = window.desktop?.onOpenFile(file => { void openBytesRef.current(file.name, file.bytes, file.path); });
    const offDiagnostics = window.desktop?.onDiagnosticRequest?.(requestId => recordDiagnostic({ level: 'info', event: 'audio.snapshot', fields: audioDiagnosticSnapshot(projectRef.current, engine, playbackModeRef.current) }, requestId));
    void window.desktop?.rendererReady();
    return () => { canceled = true; engine.onContextState = undefined; engine.onPlaybackError = undefined; engine.stop(); off?.(); offOpen?.(); offDiagnostics?.(); };
  }, []);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!dirty && !hasHeldRecording) return;
      try { const snapshot = previewRecordingProject(projectRef.current, keysHeld.current.values(), engine.position(), editorDocumentKey).project; const bytes = saveNbsx(snapshot); if (window.desktop) void window.desktop.autosave(bytes).catch(error => setMessage(`自动保存失败：${String(error)}`)); else if (bytes.length < 3 * 1024 * 1024) localStorage.setItem('nbsx-recovery', bytesToBase64(bytes)); }
      catch (error) { setMessage(`自动保存失败：${String(error)}`); }
    }, 30000); return () => clearInterval(timer);
  }, [dirty, hasHeldRecording, editorDocumentKey]);
  useEffect(() => { const protect = (e: BeforeUnloadEvent) => { if (unsaved) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', protect); return () => window.removeEventListener('beforeunload', protect); }, [unsaved]);
  useEffect(() => { document.title = showHub ? `工程 — ${APP_NAME}` : `${unsaved ? '● ' : ''}${project.name} — ${APP_NAME}`; }, [project.name, unsaved, showHub]);
  const exportGeneration = exportOwner.current.generation;
  useEffect(() => { if (prepared && !isCurrentExport(exportOwner.current, prepared)) setPrepared(undefined); }, [prepared, exportGeneration]);
  const rootChoice = roots.find(r => r.root === resourceRoot);
  const referenceAsset = project.assets.find(a => a.id === project.reference?.assetId);
  useEffect(() => {
    let canceled = false;
    setReferencePreview(undefined);
    if (referenceAsset?.data) void engine.loadReference(projectRef.current).then(buffer => {
      if (!canceled && buffer) setReferencePreview({ data: referenceAsset.data!, peaks: waveformPeaks(Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch)), buffer.sampleRate) });
    }).catch(error => { if (!canceled) setMessage(`参考音频读取失败：${String(error)}`); });
    return () => { canceled = true; };
  }, [referenceAsset?.data, engine]);
  const referencePeaks = referencePreview?.data === referenceAsset?.data ? referencePreview?.peaks : undefined;
  const changeReference = (patch: { startTick?: number; gain?: number }) => { if (playbackMode === 'native-compare') stop(); else finishHeld.current(); commit('调整参考音频', p => { if (p.reference) Object.assign(p.reference, patch); }); };
  const removeReference = () => { if (playbackMode === 'native-compare') stop(); else finishHeld.current(); commit('移除参考音频', p => { p.reference = undefined; }); };


  const activity = useAgentActivity(session, studioRoot, (entry, point) => {
    const value = session.project;
    const regionId = point?.regionId ?? entry.regionId ?? entry.regions?.find(r => r.after)?.after?.id;
    const region = value.regions.find(r => regionId ? r.id === regionId : r.patternId === entry.patternId);
    const trackId = region?.trackId ?? point?.trackId ?? entry.trackId;
    if (!trackId || !value.tracks.some(t => t.id === trackId)) return;
    const noteIds = point ? [point.id] : (entry.changes ?? []).flatMap(change =>
      change.after && change.patternId === region?.patternId ? [change.after.id] : []);
    setInstrumentFilter('');
    restoreSelection(value, { trackId, regionId: region?.id, noteIds, focus: region ? 'piano' : 'arrangement' });
    if (noteIds.length) setPianoViewRequest(v => ({id: (v?.id ?? 0) + 1, mode: 'selection'}));
    requestAnimationFrame(() => {
      if (session.project !== value) return;
      const selector = region ? '[data-region-id="' + CSS.escape(region.id) + '"]' : '[data-track-id="' + CSS.escape(trackId) + '"]';
      studioRoot.current?.querySelector(selector)?.scrollIntoView({block:'nearest', inline:'nearest'});
    });
  }, setMessage);
  const agent = useAgentControl(session,{
    onActivity: activity.record,
    selection:selectionSnapshot,busy:()=>modalRef.current==='recovery'
      || (modalRef.current !== null && projectEditModals.has(modalRef.current))
      || !!numberDrafts.current.size||[...keysHeld.current.values()].some(k=>k.capture)||!!replacementPrompt.current,
    select:(s,reveal)=>{restoreSelection(session.project,s);if(reveal){
      setInstrumentFilter('');const id=s.regionId??s.audioClipId??s.trackId;
      if(id)requestAnimationFrame(()=>studioRoot.current?.querySelector('[data-'+(s.regionId?'region':s.audioClipId?'clip':'track')+'-id="'+CSS.escape(id)+'"]')?.scrollIntoView({block:'nearest',inline:'center'}));
      if(s.noteIds.length)setPianoViewRequest({id:Date.now(),mode:'selection'});
    }},
    onEdit:e=>{setShowHub(false);setHasWorkspace(true);numberEditOwner.current={project:session.project,generation:numberEditOwner.current.generation+1};
      restoreSelection(session.project,session.selection);setDirty(session.project!==savedSnapshot.current);setMessage(e.label);},
    engine,prepare:ensurePreviewSamples,playbackGeneration:()=>stopEpoch.current,play:async()=>{if(!engine.playing){await togglePlay();if(!engine.playing)throw Error('无法开始播放，请检查监听音源');}},stop,seek,filePath,forSave:projectForSave,
    saved:(snapshot,path)=>{savedSnapshot.current=snapshot;setFilePath(path);setDirty(snapshot!==session.project);
      if(snapshot===session.project)void window.desktop?.clearRecovery(snapshot.id).catch(e=>setMessage(String(e)));},message:setMessage
  });
  return <div className="studio workstation" ref={studioRoot} data-revision={revision} data-document-key={editorDocumentKey} data-project-id={project.id} data-appearance={preferences.appearance} data-number-draft-pending={hasNumberDraft} onKeyDownCapture={handlePickerKeyCapture} onPointerDownCapture={clearGlobalChordOutside} onFocusCapture={clearGlobalChordOutside} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void dropFiles(Array.from(e.dataTransfer.files), positionRef.current); }}>
    <LiquidGlassTheme enabled={preferences.appearance === 'liquid-glass'} root={studioRoot} quality={preferences.glassQuality} />
    <input ref={nbsFileInput} type="file" hidden accept=".nbs" onChange={e=>{
      const file=e.target.files?.[0]; if(file) void chooseNbsGrid(file); e.target.value='';
    }}/>
    <input ref={fileInput} type="file" hidden accept=".nbsx,.nbs,.mid,.midi,.flp" onChange={e => { const file = e.target.files?.[0]; if (file) void file.arrayBuffer().then(bytes => openBytes(file.name, new Uint8Array(bytes))); e.target.value = ''; }} />
    <input ref={referenceInput} type="file" hidden accept="audio/*" onChange={e => { const file = e.target.files?.[0]; if (file) void file.arrayBuffer().then(bytes => importReference({ name: file.name, bytes: new Uint8Array(bytes) })); e.target.value = ''; }} />
    {showHub && <ProjectHub current={hasWorkspace ? project.name : undefined} error={hubError} onResume={() => setShowHub(false)}
      onNew={() => newProject()} onCommunity={() => setModal('community')} onBrowse={open} onOpen={async path => {
        setHubError('');
        const file = await window.desktop!.recentProjects!.open(path);
        await openBytes(file.name, file.bytes, file.path);
      }} />}
    <div className="editor-content" hidden={showHub}>
    <div className="studio-topbar">
    <div className="menu-bar"><div className="brand"><PianoKeys size={17} weight="fill" /><span>{APP_NAME}</span><span className="name-divider" aria-hidden="true">/</span><div className="project-title"><CommitTextInput aria-label="工程名称" value={project.name} contextKey={`${editorDocumentKey}:${project.id}:name`} onPendingChange={pending => setNumberPending('project-name', pending)} onCommit={value => !!runEditCommand('project.setMeta',{name:value},'重命名工程')} />{unsaved && <i aria-label={hasNumberDraft ? "属性输入待确认" : "未保存"} title={hasNumberDraft ? "属性输入待确认" : "未保存"}>•</i>}</div></div><MenuBar menus={menus} onCommand={command => commands.current[command]?.()} /><div className="utility-tools"><button type="button" className="preset-label" aria-label="操作预设" title={preferences.preset.toUpperCase() + ' 操作预设'} onClick={() => { setSettingsTab('keys'); setModal('settings'); }}><Keyboard size={16}/></button><button className="quiet-button" data-testid="open-audio-assist" title="音频辅助扒谱" aria-label="音频辅助扒谱" onClick={() => openAudioAssist('chords')}><Waveform size={16} /></button><button className="quiet-button" data-testid="open-audio-split" aria-label="音频分轨" title="音频分轨" onClick={() => openAudioAssist('split')}><Stack size={16} /></button><button className="quiet-button" aria-label="参考音频" title="参考音频" onClick={() => void importReference()}><MusicNotes size={16} /></button><IconButton label="设置" onClick={() => setModal('settings')}><GearSix size={16} /></IconButton></div></div>
    <header className="control-bar">
      <div className="toolbar edit-tools"><div className="toolbar-group"><IconButton label="显示音色库" active={preferences.showLibrary} onClick={() => setPrefs({ showLibrary: !preferences.showLibrary })}><List size={16} /></IconButton><IconButton label="显示检查器" active={preferences.showInspector} onClick={() => setPrefs({ showInspector: !preferences.showInspector })}><SlidersHorizontal size={16} /></IconButton></div><span className="toolbar-divider" /><div className="toolbar-group tool-select"><IconButton label="绘制音符" active={tool === 'draw'} onClick={() => setTool('draw')}><PencilSimple size={16} /></IconButton><IconButton label="选择音符" active={tool === 'select'} onClick={() => setTool('select')}><Cursor size={16} /></IconButton><IconButton label="擦除音符" active={tool === 'erase'} onClick={() => setTool('erase')}><Eraser size={16} /></IconButton></div><span className="toolbar-divider" /><label className="inline-select" title="网格吸附"><select aria-label="网格吸附" value={preferences.snap} onChange={e => setPrefs({ snap: +e.target.value })}><option value="0">自由</option>{[4, 8, 16, 32, 64].map(n => <option key={n} value={n}>1/{n}</option>)}</select></label><label className="inline-select" title="新音符显示时值"><select aria-label="新音符显示时值" value={preferences.noteLength} onChange={e => setPrefs({ noteLength: +e.target.value })}>{[1, 2, 4, 8, 16, 32, 64].map(n => <option key={n} value={n}>1/{n}</option>)}</select></label><button className="quiet-button" disabled={!canEditSelection} onClick={() => commands.current.quantize()} title="量化选中音符" aria-label="量化选中音符"><GridFour size={15}/></button><IconButton label="电脑键盘演奏" active={keyboardEnabled} onClick={() => setKeyboardEnabled(!keyboardEnabled)}><PianoKeys size={16} /></IconButton></div>
      <div className="transport"><IconButton transportOnly label="停止并回到起点" onClick={() => { stop(); seek(0); }}><Stop size={19} weight="fill" /></IconButton><IconButton transportOnly label={playing ? '暂停' : '播放'} className={`play-button ${playing ? 'is-playing' : ''}`} onClick={() => void togglePlay()}>{playing ? <Pause size={21} weight="fill" /> : <Play size={21} weight="fill" />}</IconButton><IconButton label="录入 MIDI / 电脑键盘" active={recording} className="record-button" onClick={() => void toggleRecord()}><Record size={21} weight="fill" /></IconButton><IconButton transportOnly label="循环播放工程" active={loop} onClick={toggleLoop}><Repeat size={20} /></IconButton><IconButton transportOnly label="节拍器" className="metronome-button" active={preferences.metronome === true} onClick={() => commands.current.metronome()}><Metronome size={19} /></IconButton>
        <div className="lcd"><div className="position" title="小节 · 拍 · 位置"><strong data-testid="transport-position">{meterMap.format(playhead)}</strong></div><div><CommitNumberInput aria-label="当前位置速度 BPM" min={.01} max={10000} step={.01} contextKey={`${editorDocumentKey}:${project.id}:tempo:${activeTempo.tick}`} disabled={playing && playbackMode === 'native-compare'} value={Math.round(activeTempo.bpm * 100) / 100} onPendingChange={pending => setNumberPending('tempo-bpm', pending)} onCommit={value => commit('修改速度节点', p => { p.tempos = p.tempos.filter(item => item.tick !== activeTempo.tick); p.tempos.push({ tick: activeTempo.tick, bpm: value }); p.tempos.sort((a,b) => a.tick-b.tick); })} /></div><button className="signature signature-button" aria-label="编辑速度与拍号" title={playbackMode === 'native-compare' ? '编辑速度与拍号（暂停原生对照）' : '编辑速度与拍号'} onClick={() => commands.current.timing()}><strong data-testid="transport-signature">{activeMeter.numerator}/{activeMeter.denominator}</strong></button></div>
      </div>
      <div className="output-controls"><div className="master-control"><SpeakerHigh size={17} /><CommitRangeInput aria-label="总音量" min={0} max={200} value={project.audio.masterGain * 100} contextKey={`${editorDocumentKey}:master`} owner={numberEditOwner.current} getOwner={() => numberEditOwner.current} onPrepare={finishNumberDraft} onPreview={value => previewMixerMaster(value === undefined ? undefined : value / 100)} onCommit={value => changeMixerMaster(value / 100)} formatValue={value => `${Math.round(value)}%`} /></div><button className="export-button" onClick={openExport} title="导出" aria-label="导出"><DownloadSimple size={17} /></button></div>
    </header>
    </div>

    <main className="workspace">
      {preferences.showLibrary && <aside className="library" aria-label="音色库"><InstrumentLibrary instruments={project.instruments} value={track?.instrumentId}
        loaded={id=>!!engine.bufferFor(id)} onPick={id=>{
          if (track && !track.locked) changeTrack(track.id, { instrumentId: id });
          void audition(66, { ...newNote(0, 66), instrumentId: id });
        }}/></aside>}
      <section className="center-workspace"><ResizableEditorPanels trackJump={trackJump} activePanel={focus} onActivePanel={setFocus} minimumTop={referenceAsset ? 194 : 150} minimumBottom={preferences.showMixer ? 152 : 230} arrangement={<><div className="section-heading arrangement-heading"><div className="arrangement-heading-tools"><TrackInstrumentFilter tracks={project.tracks} instruments={project.instruments} value={instrumentFilter} onChange={filterInstruments} context="编曲区" />{track && instrumentFilter && track.instrumentId !== instrumentFilter && <button onClick={() => filterInstruments(track.kind==='audio'?'__audio__':track.instrumentId)} title="切换筛选以显示当前选中轨道">显示当前轨道</button>}{hiddenRegionCount > 0 && <button onClick={() => filterInstruments('')}>显示全部所选</button>}<span className="arrangement-issue" role="status" title={selectedRegions.size > 0 && regionGroupIssue || undefined}><Warning size={12} aria-hidden="true" style={{ visibility: selectedRegions.size > 0 && regionGroupIssue ? 'visible' : 'hidden' }} /><span className="arrangement-issue-message">{selectedRegions.size > 0 ? regionGroupIssue : ''}</span></span>{cycleRange && <button type="button" aria-label="清除循环范围" title="清除循环范围并退出循环播放" onClick={clearCycle}><X size={13} />清除循环</button>}<details className="clip-actions" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key === 'Escape') {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
              event.stopPropagation();
            }
          }}><summary>片段操作 <CaretDown size={12}/></summary><div className="actions-list" onClick={event => {
              if ((event.target as Element).closest('button:enabled')) event.currentTarget.closest('details')!.open = false;
            }}><span className="tiny-divider" />{lastClipboardKind.current === 'regions' && regionClipboard.current && <span className="field-hint" aria-label="片段剪贴板">{regionClipboard.current.regions.length} 个片段 · 播放头 → {track?.name ?? '新轨道'}</span>}<button aria-label="粘贴片段" disabled={!canPasteRegionSelection} onClick={pasteSelection} title={regionPasteTargetIssue || `在播放头粘贴到${track?.name ?? '新轨道'}`}>粘贴片段</button><button aria-label="在播放头拆分片段" disabled={!!(selectedAudioClips.size ? audioSplitIssue : regionSplitIssue)} onClick={splitSelectedRegions} title={(selectedAudioClips.size ? audioSplitIssue : regionSplitIssue) || `${displayShortcut(bindings['split-region'], shortcutPlatform)} · 在 ${meterMap.format(playhead)} 拆分`}><Scissors size={13} /> 拆分</button><button disabled={selectedAudioClips.size ? !!audioSelectionIssue : !!regionGroupIssue} onClick={duplicateCurrentRegion} title={regionGroupIssue || '为全部所选片段创建独立副本'}><Copy size={13} /> 独立复制</button><button className={region?.loop ? 'selected-text' : ''} aria-pressed={!!region?.loop} disabled={!region || selectedRegions.size !== 1 || track?.locked} onClick={() => region && changeRegion(region.id, { loop: !region.loop })}><Repeat size={14} /> 片段循环</button><span className="tiny-divider" /><button aria-label="局部循环" className={loop && cycleEnabled ? 'selected-text' : ''} aria-pressed={loop && cycleEnabled} onClick={toggleCycle} title="标尺上半区拖动设置范围；范围随工程保存"><Repeat size={13} /> 局部循环</button><button aria-label="按所选片段设置循环" onClick={cycleSelection} disabled={!selectedRegions.size && !selectedAudioClips.size}>循环所选</button><span className="tiny-divider" /><div className="drum-track-actions"><button aria-label="添加鼓组轨道" onClick={addDrumTrack}>＋ 添加鼓组轨道</button>{track?.drumPresetId && <><button className="drum-preset-edit-entry" aria-label="编辑鼓组预设" data-testid="edit-drum-preset-toolbar" disabled={track.locked} onClick={openDrumPresetEditor}>编辑鼓组预设</button></>}{track?.drumPresetId && <span data-testid="active-drum-preset" title="应用修改会影响所有引用轨道；需独立编辑请在管理器复制为独立预设。">{activeDrumPreset?.name ?? '预设缺失'} · {drumPresetReferences} 轨引用</span>}</div></div></details><button aria-label="缩小编曲区" onClick={() => setArrangementZoom(v => clamp(v - 6, 16, 100))}><Minus size={12} /></button><button aria-label="放大编曲区" onClick={() => setArrangementZoom(v => clamp(v + 6, 16, 100))}><Plus size={12} /></button></div></div>
        <Arrangement showMixer={preferences.showMixer} trackJump={trackJump} onTrackLocated={request=>setTrackJump(pending=>pending===request?undefined:pending)} onArrangementTrackAction={action => {
    let issue: string | undefined;
    const labels = {create: '创建轨道分组', toggle: '折叠或展开分组', rename: '重命名分组', ungroup: '解组', move: '调整轨道顺序'};
    commit(labels[action.type], current => { issue = applyArrangementTrackAction(current, action); });
    if (issue) setMessage(issue === 'Drag a group header to move the entire group.' ? '拖动分组把手移动整组；成员只能在同组内排序。' : issue);
  }} appearance={preferences.appearance} placement={clipPlacement} onCycleClear={clearCycle} onAddDrumTrack={addDrumTrack} hasUsedStemSplitter={stemSelections.current.has(project.id)} onAudioTrim={trimAudioClip} onMidiChordAction={midiChordAction} onEditGlobalChord={editGlobalChord} onCreateGlobalChord={createGlobalChord} onDeleteGlobalChord={removeGlobalChord} selectedGlobalChord={selectedGlobalChord} onSelectGlobalChord={selectGlobalChord} onEditChordGroup={changeChordGroup} showChordTrack={showChordTrack} onToggleChordTrack={commands.current['chord-track']} onTrackDelete={id => deleteCurrentTrack(id)} project={project} preset={preferences.preset} selectedAudioClips={selectedAudioClips} onAudioSelect={selectAudioClips} onRegionGroupCopy={copyMovedRegions} onNumberPending={setNumberPending} cycleRange={cycleRange} cycleEnabled={loop && cycleEnabled} onCycleChange={changeCycleRange} onMuteRegions={toggleRegionMute} onRegionAction={(value, action) => { selectRegion(value); setFocus('arrangement'); setTimeout(() => commands.current[action]?.(), 0); }} audioPeaks={audioPeaks} onAudioDrop={dropArrangementAudio} onImportAudio={window.desktop?.chooseAudioAssistInput ? id => void chooseArrangementAudio(id) : undefined} onFilesDrop={(files,tick,trackId) => void dropFiles(files,tick,trackId)} onAudioMove={moveAudioClip} onAudioAction={(clip,action)=>void audioClipAction(clip,action)} instrumentFilter={instrumentFilter} meter={meterMap} snap={preferences.snap} zoom={arrangementZoom} selectedRegion={region?.id ?? ''} selectedRegions={selectedRegions} onRegionSelection={selectRegionGroup} onRegionGroupChange={changeRegionGroup} onGestureMessage={setMessage} selectedTrack={track?.id ?? ''} playhead={playhead} gestureOwner={numberEditOwner.current} getGestureOwner={() => numberEditOwner.current} onSelect={selectRegion} onTrack={selectTrack} onTrackOpen={openTrackDrumPreset} onTrackChange={changeTrack} onRegionChange={changeRegion} onTrimRegion={trimCurrentRegion} onAddTrack={addTrack} onCreateRegion={createRegion} onSeek={seek} onFocus={() => setFocus('arrangement')} referencePeaks={referencePeaks} onReferenceChange={changeReference} onReferenceRemove={removeReference} />
        </>} piano={<><div className="editor-heading">
          {overview && <MultiRollTarget roll={overview} meter={meterMap} isolated={isolated} onToggle={() => toggleRollFocus()} onChange={next => {
            selectRegion(next.region);
            setFocus('piano');
            studioRoot.current?.querySelector<HTMLCanvasElement>('.piano-viewport canvas')?.focus({preventScroll:true});
          }} />}
          <div className="roll-tools"><button aria-label="显示全部音符" title="显示所选片段全部音符" disabled={!pattern} onClick={() => commands.current['piano-fit-all']()}>适配全部</button><button aria-label="显示所选音符" title="显示所选音符" disabled={multi ? !selectedNotes.size : !selected.length} onClick={() => commands.current['piano-fit-selection']()}>适配所选</button><PianoZoomControls drums={!multi && !!track?.drumPresetId} zoom={zoom} rowHeight={pianoRowHeight} onZoom={setZoom} onRowHeight={setPianoRowHeight} disabled={!pattern} /></div></div>
        {pattern && track && region ? <AgentPianoRoll editingDrum={modal==='drum-presets' ? drumEditor?.target?.midi : undefined} onEditDrum={editDrumRow} activity={activity} tempo={tempoMap} editFeedback={editFeedback} instruments={project.instruments} multi={multi} isolated={isolated} onToggleSource={overview ? toggleRollFocus : undefined} drumRows={!multi && track.drumPresetId ? gmDrumRows(project.drumPresets?.find(preset => preset.id === track.drumPresetId), project.instruments) : undefined} guidePitches={multi ? undefined : project.drumPresets?.find(preset => preset.id === track.drumPresetId)?.mappings.map(mapping => mapping.trigger)} viewKey={`${editorDocumentKey}:${project.id}:${multi?.pattern.id ?? region.id}`} viewRequest={pianoViewRequest} pattern={rollPattern!} track={rollTrack!} gestureOwner={numberEditOwner.current} getGestureOwner={() => numberEditOwner.current} onPrepareGesture={preparePianoGesture} preset={preferences.preset} region={multi ? undefined : region} onTrimRegion={trimCurrentRegion} ppq={project.ppq} meter={meterMap} origin={rollOrigin} onSeek={seek} selected={selectedNotes} tool={tool} snap={preferences.snap} noteLength={preferences.noteLength} zoom={zoom} playhead={multi ? playhead : region && pattern ? patternPlayhead(playhead, region, pattern) : -1} onZoom={setZoom} rowHeight={pianoRowHeight} onRowHeight={setPianoRowHeight} onSelect={selectRollNotes} onMuteNotes={toggleNoteMute} onSelectRows={selectKeyboardRows} onEdit={editNotes} onAudition={(midi, note) => void audition(midi, note, multi && note ? note.tick : undefined, note && multi?.byId.get(note.id)?.source.track)} onFocus={() => setFocus('piano')} /> : <div className="editor-empty"><PianoKeys size={32} />{track?.kind!=='audio' && <button disabled={track?.locked} onClick={() => track ? createRegion(track.id, playhead) : addTrack()}>{track ? '在当前轨道创建片段' : '添加轨道'}</button>}</div>}
        </>} />
        {preferences.showMixer && <Mixer project={project} onPrepareChannelToggle={finishNumberDraft} selectedTrack={track?.id ?? ''} instrumentFilter={instrumentFilter} onInstrumentFilter={filterInstruments} onSelect={selectMixerTrack} onTrackChange={changeMixerTrack} onMasterChange={changeMixerMaster} onTrackPreview={previewMixerTrack} onMasterPreview={previewMixerMaster} meters={meters} masterMeter={masterMeter} stereo={stereoMeters} playing={playing} meterScope={mixerMeterScope} gestureOwner={numberEditOwner.current} getGestureOwner={() => numberEditOwner.current} numberContextKey={`${editorDocumentKey}:${numberGeneration}`} getNumberContextKey={() => `${editorDocumentKey}:${numberEditOwner.current.generation}`} onNumberPending={setNumberPending} />}
      </section>
      {preferences.showInspector && <aside className="inspector" aria-label="检查器"><div className="inspector-content">{firstNote && <div className="inspector-section">{selected.length > 1 && <div className="inspector-heading">{selected.length} 个已选</div>}<div className="pitch-summary"><div className="pitch-caption"><i style={{background:track?.color}}/>{track?.name}</div><div className="note-display"><strong>{noteName(firstNote.midi)}</strong><div className="pitch-ids"><b>MIDI {firstNote.midi}</b><span>{track?.drumPresetId ? '鼓组触发键 · 实际音高见映射' : !inNoteBlockRange(firstNote.midi + firstNote.detune / 100, project.instruments.find(instrument => instrument.id === (firstNote.instrumentId ?? track?.instrumentId))?.rootMidi) ? '超出原版音域' : '原版音域内'}</span></div></div></div>{!track?.drumPresetId && (!inNoteBlockRange(firstNote.midi + firstNote.detune / 100, project.instruments.find(instrument => instrument.id === (firstNote.instrumentId ?? track?.instrumentId))?.rootMidi)) && <div className="field-hint">实时试听保留实际音高；原版播放需要资源包或模组支持。</div>}<Field label={track?.drumPresetId ? '触发键' : '音高'}><CommitNumberInput aria-label="音符 MIDI 音高" value={firstNote.midi} min={0} max={127} step={1} integer contextKey={numberContext} disabled={track?.locked} onPendingChange={pending => setNumberPending('midi', pending)} onCommit={value => commitNoteNumber({ midi: value })} /></Field><div className="timing-pair"><Field label="开始（拍）"><CommitNumberInput aria-label="音符开始拍" value={firstNote.tick / project.ppq} min={0} max={MAX_PROJECT_TICK / project.ppq} step={.25} contextKey={numberContext} disabled={track?.locked} onPendingChange={pending => setNumberPending('tick', pending)} onCommit={value => commitNoteNumber({ tick: Math.max(0, inspectorBeatTicks(value, project.ppq)) })} /></Field><Field label="时值（拍）"><CommitNumberInput aria-label="音符显示时值" value={firstNote.duration / project.ppq} min={1 / project.ppq} max={MAX_PROJECT_TICK / project.ppq} step={.25} contextKey={numberContext} disabled={track?.locked} onPendingChange={pending => setNumberPending('duration', pending)} onCommit={value => commitNoteNumber({ duration: Math.max(1, inspectorBeatTicks(value, project.ppq)) })} /></Field></div><Field label="力度"><CommitRangeInput aria-label="音符力度" min={0} max={100} value={firstNote.velocity * 100} disabled={track?.locked} contextKey={noteRangeContext} owner={numberEditOwner.current} getOwner={() => numberEditOwner.current} onPrepare={finishNumberDraft} onPreview={previewNoteRange('velocity')} onCommit={value => updateNotes({ velocity: value / 100 })} formatValue={value => `${Math.round(value)}%`} /></Field><Field label="左右"><CommitRangeInput aria-label="音符左右声像" min={-100} max={100} value={firstNote.pan * 100} disabled={track?.locked} contextKey={noteRangeContext} owner={numberEditOwner.current} getOwner={() => numberEditOwner.current} onPrepare={finishNumberDraft} onPreview={previewNoteRange('pan')} onCommit={value => updateNotes({ pan: value / 100 })} formatValue={value => value === 0 ? '居中' : `${value > 0 ? 'R' : 'L'} ${Math.abs(Math.round(value))}`} /></Field><details className="extra"><summary>更多音符参数 <CaretDown size={12}/></summary><Field label="上下 / 方块"><CommitNumberInput aria-label="音符上下位置" value={firstNote.height} min={-64} max={64} step={.25} contextKey={numberContext} disabled={track?.locked} onPendingChange={pending => setNumberPending('height', pending)} onCommit={value => commitNoteNumber({ height: value })} /></Field><Field label="微调 / 音分"><CommitNumberInput aria-label="音符微调音高" value={firstNote.detune} min={-32768} max={32767} step={1} contextKey={numberContext} disabled={track?.locked} onPendingChange={pending => setNumberPending('detune', pending)} onCommit={value => commitNoteNumber({ detune: value })} /></Field><Field label="音色覆盖"><select aria-label="单音符音色" value={firstNote.instrumentId ?? ''} onChange={e => updateNotes({ instrumentId: e.target.value || undefined })}><option value="">跟随轨道</option>{project.instruments.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>{!track?.drumPresetId && <button className="text-button" disabled={track?.locked} onClick={() => openSampleReplacement('notes')}>替换所选音符的采样…</button>}</details></div>}
        {canEditSelection && <RollBatchControls key={numberContext} roll={multi} ids={selectedNotes} division={preferences.snap || 16}
          onVelocity={(value, mode) => {
            if (!multi || !finishNumberDraft()) return;
            editNotes('批量调整力度', notes => changeNoteVelocities(notes, selectedNotes, value, mode));
            studioRoot.current?.querySelector<HTMLCanvasElement>('.piano-viewport canvas')?.focus({preventScroll:true});
          }}
          onQuantize={(strength,swing) => {
            if (!finishNumberDraft()) return;
            quantizeNoteSelection(strength,swing);
            studioRoot.current?.querySelector<HTMLCanvasElement>('.piano-viewport canvas')?.focus({preventScroll:true});
          }} />}
        {track && <div className="inspector-section"><div className="current-track">{track.kind === 'audio' ? <Waveform size={32} /> : <InstrumentBlock instrumentId={track.instrumentId} size={32}/>}<div><strong>{track.name}</strong><small>{project.instruments.find(item=>item.id===track.instrumentId)?.name}</small></div></div><details className="extra"><summary>轨道与片段参数 <CaretDown size={12}/></summary><div className="button-row" aria-label="轨道整理"><button aria-label="上移当前轨道" disabled={!!trackManagement.upIssue} title={trackManagement.upIssue || "与上一条可见轨道交换位置"} onClick={() => moveCurrentTrack(-1)}>上移</button><button aria-label="下移当前轨道" disabled={!!trackManagement.downIssue} title={trackManagement.downIssue || "与下一条可见轨道交换位置"} onClick={() => moveCurrentTrack(1)}>下移</button><button aria-label="删除当前轨道" disabled={!!trackManagement.deleteIssue} title={[trackManagement.deleteIssue, trackManagement.deleteDescription].filter(Boolean).join(" ")} onClick={() => deleteCurrentTrack()}>{track.audioGroup?'删除组及子轨':'删除轨道'}</button></div>{trackManagement.hidden && <p className="field-hint">当前轨道被筛选隐藏。<button className="text-button" onClick={() => filterInstruments(track.kind==='audio'?'__audio__':track.instrumentId)}>显示当前轨道</button></p>}<Field label="名称"><CommitTextInput aria-label="轨道名称" value={track.name} contextKey={`${editorDocumentKey}:${track.id}:name`} onPendingChange={pending => setNumberPending('track-name', pending)} onCommit={value => changeTrack(track.id, { name: value })} /></Field>{track.kind!=='audio' && <><Field label="默认音色"><select aria-label="轨道默认音色" value={track.instrumentId} onChange={e => changeTrack(track.id, { instrumentId: e.target.value })}>{project.instruments.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field><button className="text-button" disabled={track.locked || !!track.drumPresetId} onClick={() => openSampleReplacement('track')}>替换轨道默认音色采样…</button>{track.drumPresetId && <p className="field-hint">鼓组实际声音在映射预设中编辑；不替换触发轨占位音色。</p>}</>}{region && <>{selectedRegions.size > 1 && <p className="field-hint">仅单片段可编辑名称、长度、所属轨道和循环；请先单独选择一个片段。</p>}<Field label="片段所属轨道"><select aria-label="片段所属轨道" value={region.trackId} disabled={track.locked || selectedRegions.size !== 1} onChange={e => changeRegion(region.id, { trackId: e.currentTarget.value })} title="移动后跟随目标轨道的默认音色、混音和 Delay；保留单音符音色覆盖。">{project.tracks.map((item, index) => <option key={item.id} value={item.id} disabled={item.locked}>{index + 1}. {item.name}{item.locked ? '（已锁定）' : ''}</option>)}</select></Field><p className="field-hint">移动后跟随目标轨道的默认音色、混音和 Delay；单音符音色覆盖保持不变。</p><Field label="片段名称"><CommitTextInput aria-label="片段名称" value={region.name ?? pattern?.name ?? ''} contextKey={`${editorDocumentKey}:${region.id}:name`} disabled={track.locked || selectedRegions.size !== 1} onPendingChange={pending => setNumberPending('region-name', pending)} onCommit={renameCurrentRegion} /></Field><Field label="片段长度 / 四分拍"><CommitNumberInput aria-label="片段长度" value={region.length / project.ppq} min={Math.max(1 / project.ppq, Math.min(.25, Math.round(project.ppq / 4) / project.ppq))} max={MAX_PROJECT_TICK / project.ppq} step={1} contextKey={numberContext} disabled={track.locked || selectedRegions.size !== 1} onPendingChange={pending => setNumberPending('region-length', pending)} onCommit={commitRegionLength} /></Field></>}</details></div>}
        {track && track.kind!=='audio' && <div className="inspector-section"><details className="extra"><summary>鼓组映射 <CaretDown size={12}/></summary><span>{project.drumPresets?.find(preset => preset.id === track.drumPresetId)?.name ?? '普通音符轨道'}</span>{track.drumPresetId && <button onClick={openDrumSteps} disabled={recording || track.locked}>鼓组步进…</button>}<button data-testid="edit-drum-preset" disabled={track.locked} onClick={openDrumPresetEditor}>{track.drumPresetId ? '管理映射预设…' : '绑定 / 管理鼓组预设…'}</button></details></div>}
        {track && track.kind!=='audio' && <details className="effect-fold"><summary>Delay 回声 <CaretDown size={12}/></summary><DelayEditor value={track.delay} onFishbone={()=>setModal('fishbone-preview')} disabled={track.locked} contextKey={delayContext} onChange={changeTrackDelay} onPendingChange={setNumberPending} previewDuration={delayPreviewDuration} secondsPerBeat={60 / tempoMap.at(delayPreviewOrigin).bpm} /></details>}
        <details className="inspector-section verification extra"><summary>声音配置 <CaretDown size={12}/></summary><strong>{profile.name}</strong><span className="verification-state">{profile.status === 'partially-measured' ? '部分游戏场景已对照' : '待游戏录音验收'}</span><small>平面声场 · 左右 / 上下<br />{library?.nativeLibrary ? '原生 OpenAL 可用于离线导出' : 'Web Audio 预览引擎'}</small><button className="text-button" onClick={() => { setSettingsTab('audio'); setModal('settings'); }}>查看声音设置…</button></details>
      </div></aside>}
    </main>
    <footer className="status-bar">{window.desktop?.agent &&
      <AgentActivity activity={activity} state={agent.state} revision={revision} zoom={arrangementZoom}
        onRevoke={()=>agent.update(window.desktop!.agent!.revoke())}
        onDisconnect={()=>agent.update(window.desktop!.agent!.enable(false))}/>}<div className="status-message">{message && <span className={`status-dot ${library ? 'ready' : ''}`} />}{message}</div><button className={`warning-count ${warnings.length ? 'has-warnings' : ''}`} onClick={() => setModal('help')}><Warning size={13} /> {warnings.length}</button><span>{project.tracks.length} 轨 · {flatCount === undefined ? '音符展开超限' : flatCount.toLocaleString() + ' 音符'}</span><span className="status-divider" /><button className={preferences.showMixer ? 'active-text' : ''} onClick={() => setPrefs({ showMixer: !preferences.showMixer })}><SlidersHorizontal size={14} /> 混音器</button><button onClick={() => setModal('help')}>快捷操作</button></footer>
    </div>

    {audioImport && <div className="audio-source-target" role="status">{audioImport.name} · {audioImport.message}<button onClick={() => {
      cancelAudioTask();
      setMessage(`已取消${audioImport.kind === 'chords' ? '和弦分析' : audioImport.kind === 'tempo' ? '曲速检测' : '音频导入'}。`);
    }}>{audioImport.kind === 'chords' ? '取消和弦分析' : audioImport.kind === 'tempo' ? '取消曲速检测' : '取消音频导入'}</button></div>}
    {modal==='audio-import-options'&&audioDropOptions&&<Modal title="导入多个音频文件" onClose={()=>setModal(null)}><p>{audioDropOptions.files.length} 个文件 · 检测曲速，保持放置方式与工程速度</p><button onClick={()=>applyAudioDrop('tracks')}>每个文件新建音频轨（同一位置）</button><button disabled={!audioDropOptions.trackId||project.tracks.find(t=>t.id===audioDropOptions.trackId)?.kind!=='audio'} onClick={()=>applyAudioDrop('sequence')}>在目标音频轨顺序排列</button></Modal>}
    {modal === 'region-chords' && renderChordEditor()}
    {modal === 'audio-assist'  && <AudioAssistDialog key={editorDocumentKey} project={project} mode={audioTaskMode} directPreset={audioTarget?.preset} splitSelection={stemSelections.current.get(project.id)} selectedSource={audioTarget?{assetId:audioTarget.clip.assetId,name:audioTarget.clip.name,offsetSeconds:audioTarget.clip.offsetSeconds,durationSeconds:audioTarget.clip.durationSeconds,analysis:audioTarget.clip.analysis?.analysisPerformed !== false && audioTarget.clip.analysis ? {...audioTarget.clip.analysis, chords: regionChords(audioTarget.clip) ?? [], stems: audioTarget.clip.analysis.stems.filter(stem => stem.role === 'original')} : undefined,mode:audioTarget.mode}:undefined} onApply={(workspace, assets, applyTempo, selection) => {
        if (session.revision !== audioAssistRevision.current) throw new Error('工程已更改，请重新打开音频辅助。');
        if (audioTarget) applyTimelineAnalysis(workspace, assets, applyTempo, selection);
        else applyAudioAssist(workspace, assets, applyTempo, selection);
      }} onClose={() => {setModal(null);setAudioTarget(undefined);}} />}
    {modal === 'sample-replace' && sampleReplacement && <Modal title="替换采样" onClose={() => { if (!sampleReplacing) { setModal(null); setSampleReplacement(undefined); } }}><div className="modal-body">{(() => { try { const inspected = inspectSampleReplacement(project, sampleReplacement); return <><p>目标：<strong>{inspected.targetLabel}</strong></p><p>音色：<strong>{inspected.instrument.name}</strong>。工程内引用：{inspected.references.trackDefaults} 条轨道默认音色、{inspected.references.noteOverrides} 个覆盖音符、{inspected.references.drumHits} 个鼓组子音符。</p><p>独立替换会为此目标创建独立音色；其他轨道、覆盖音符和共享鼓组保持原采样。</p><div className="button-row"><button className="primary" disabled={sampleReplacing} onClick={() => void locateSample(false)}>仅替换此目标（独立音色）…</button><button disabled={sampleReplacing} onClick={() => void locateSample(true)}>替换全工程该音色…</button></div><p role="status">{sampleReplacing ? '正在选择并检查采样…' : message.startsWith('采样替换未完成') ? message : '全工程替换会同时更新上述所有引用；请选择需要的范围。'}</p></>; } catch (error) { return <p role="alert">{String(error)}</p>; } })()}<button disabled={sampleReplacing} onClick={() => { setModal(null); setSampleReplacement(undefined); }}>取消</button></div></Modal>}
    {modal === 'unsaved' && <Modal title="未保存的修改" onClose={() => { void resolveProjectReplacement('cancel'); }}><div className="modal-body"><p>“{project.name}”有未保存的修改。切换工程前如何处理？</p><p role="status">{replacementSaving ? '正在保存…' : replacementError || '保存取消或失败时，会保留当前工程和恢复副本。'}</p><div className="button-row end"><button disabled={replacementSaving} onClick={() => void resolveProjectReplacement('cancel')}>取消</button><button disabled={replacementSaving} onClick={() => void resolveProjectReplacement('discard')}>不保存</button><button className="primary" disabled={replacementSaving} onClick={() => void resolveProjectReplacement('save')}>保存并继续</button></div></div></Modal>}
    {modal === 'transpose-regions' && <RegionTransposeEditor project={project} ids={selectedRegions}
      selection={focus==='piano'?{primaryId:selectedRegion,ids:selectedNotes,roll:multi}:undefined}
      filter={instrumentFilter} close={()=>setModal(null)} apply={applyRegionTranspose} />}
    {modal === 'repeat-notes' && <NoteRepeatEditor project={project} primaryId={selectedRegion} ids={selectedNotes}
      editable={arrangementVisibility.editable} roll={multi} overviewCount={overview?.pattern.notes.length} close={()=>setModal(null)} apply={applyNoteRepeat}/>}
    {modal === 'repeat-regions' && <RegionRepeatEditor project={project} ids={selectedRegions}
      filter={instrumentFilter} close={()=>setModal(null)} apply={applyRegionRepeat} />}
    {modal === 'join-regions' && <RegionJoinEditor project={project} ids={selectedRegions}
      filter={instrumentFilter} close={()=>setModal(null)} apply={applyRegionJoin} />}
    {(modal === 'unlink-source' || modal === 'expand-loop') && <RegionSourceEditor project={project} ids={selectedRegions}
      mode={modal==='unlink-source'?'unlink':'expand'} filter={instrumentFilter} close={()=>setModal(null)} apply={applySourceEdit} />}
    {modal === 'extract-voice' && <VoiceExtractEditor project={project} primaryId={selectedRegion} ids={selectedNotes}
      editable={arrangementVisibility.editable} roll={multi} close={()=>setModal(null)} apply={applyVoiceExtract} />}
    {modal === 'note-events' && <NoteEvents project={project} primaryId={selectedRegion} ids={selectedNotes}
      editable={arrangementVisibility.editable} roll={multi} playhead={playhead} close={() => setModal(null)} locate={locateEvents} retime={applyEventTiming} />}
    {modal === 'note-filter' && <NoteFilterEditor initial={filterStart} project={project} primaryId={selectedRegion} ids={selectedNotes}
      editable={arrangementVisibility.editable} roll={multi} previous={restoreFilter} close={() => setModal(null)} apply={applyNoteFilter} />}
    {modal === 'note-shape' && <NoteShapeEditor initial={shapeStart} project={project} playhead={Math.round(playhead)} primaryId={selectedRegion} ids={selectedNotes}
      visible={arrangementVisibility.editable} roll={multi} close={() => setModal(null)} apply={applyNoteShape}
      output={{native:previewBackendForProject(project,library,!!window.desktop,playbackMode).type==='native' && !!window.desktop,
        stop,sounding:()=>engine.auditionActive,play:(source,preview)=>auditionTemporary(source,preview,'note-shape')}} />}
    {modal === 'fishbone-preview' && track && <FishbonePreviewDialog project={project}
      selection={{track,region,firstNote,multi,selectedNotes}} onClose={()=>setModal(null)}/>}
    {modal === 'audition-phrase' && <PhraseAudition project={project} visible={arrangementVisibility.visible}
      selection={focus==='piano' ? {kind:'notes',primaryId:selectedRegion,ids:selectedNotes,roll:multi} :
        {kind:'clips',regions:selectedRegions,audio:selectedAudioClips}}
      native={previewBackendForProject(project,library,!!window.desktop,playbackMode).type==='native' && !!window.desktop}
      close={()=>setModal(null)} stop={stop} sounding={()=>engine.auditionActive}
      play={(source,preview)=>auditionTemporary(source,preview,'audition-phrase')}/>}
    {modal === 'drum-steps' && <DrumStepEditor project={project} regionIds={selectedRegions} visible={arrangementVisibility.editable} playhead={playhead}
      close={() => setModal(null)} stop={stop} listen={previewDrumSteps} apply={applyDrumSteps} />}
    {modal === 'range-edit' && <TimeRangeEditor project={project} playhead={playhead} onApply={commitRangeEdit} close={() => setModal(null)} />}
    {modal === 'timing' && <Modal title="速度与拍号" wide onClose={() => setModal(null)}><TimingEditor project={project} contextKey={`${editorDocumentKey}:${revision}`} onNumberPending={setNumberPending} meter={meterMap} tempo={tempoMap} playhead={playhead}
      onEdit={(label, change) => {
        if (revision !== session.revision) { setMessage('工程已更改，请重新确认速度或拍号修改。'); return false; }
        commit(label, change);
      }} onSeek={seek} /></Modal>}
    {modal==='nbs-grid' && nbsImport && <NbsGridDialog key={nbsImport.token} name={nbsImport.file.name}
      header={nbsImport.header} close={closeNbsGrid} apply={applyNbsGrid}/>}
    {modal === 'flp-import' && (flpImport ? <FlpImportDialog key={flpImport.ticket} plan={flpImport.plan} onCancel={cancelFlpImport} onImport={finishFlpImport} /> : <Modal title="读取 FLP" onClose={cancelFlpImport}><div className="modal-body"><p>正在读取工程并核对可用采样…</p><div className="button-row end"><button onClick={cancelFlpImport}>取消</button></div></div></Modal>)}
    {modal==='search-track'&&<TrackSearch project={project} filter={instrumentFilter} selected={selectedTrack}
      close={()=>setModal(null)} choose={selectFoundTrack}/>}
    {modal==='commands'&&<CommandPalette menus={menus} initialQuery={commandExample} recording={recording} close={()=>setModal(null)} run={(cmd,target)=>{
      setModal(null);
      if(target?.command==='note-shape') openNoteShape(target.start);
      else if(target?.command==='note-filter') openNoteFilter(target.kind);
      else commands.current[cmd]?.();
    }}/>}
    {modal === 'settings' && <Modal title="设置" wide onClose={() => setModal(null)}><div className="settings-tabs"><button className={settingsTab === 'audio' ? 'active' : ''} onClick={() => setSettingsTab('audio')}>声音与资源</button><button className={settingsTab === 'keys' ? 'active' : ''} onClick={() => setSettingsTab('keys')}>操作与快捷键</button><button className={settingsTab === 'project' ? 'active' : ''} onClick={() => setSettingsTab('project')}>工程与保存</button>{window.desktop?.agent&&<button className={settingsTab==='agent'?'active':''} onClick={()=>setSettingsTab('agent')}>Agent 与音源</button>}<button className={settingsTab === 'appearance' ? 'active' : ''} onClick={() => setSettingsTab('appearance')}>外观</button></div><div className="modal-body">
      {settingsTab === 'audio' && <><Field label="试听方式（本机）"><select value={playbackMode} onChange={e => changePlaybackMode(e.target.value as PlaybackMode)}><option value="realtime">实时试听</option><option value="native-compare" disabled={!window.desktop}>原生离线对照</option></select></Field><Field label="工程目标版本"><input readOnly value={project.audio.profileId} /></Field><div className="research-notice" title={profile.measurementSummary}><Warning size={17} /><span>{PROFILE_STATUS[profile.status]}</span></div><Field label="本机游戏实例"><select aria-label="Minecraft 实例" value={resourceRoot} onChange={e => { const r = roots.find(r => r.root === e.target.value); setResourceRoot(e.target.value); chooseResourceVersion(r?.versions[0] ?? '', r); }}><option value="">请选择实例</option>{roots.map(r => <option key={r.root} value={r.root}>{r.root}</option>)}</select></Field><div className="form-columns"><Field label="客户端版本"><select value={resourceVersion} onChange={e => chooseResourceVersion(e.target.value)}>{rootChoice?.versions.map(v => <option key={v}>{v}</option>)}</select></Field><Field label="资源索引"><select value={resourceIndex} onChange={e => setResourceIndex(e.target.value)}>{rootChoice?.indexes.map(i => <option key={i}>{i}</option>)}</select></Field></div><div className="button-row"><button onClick={() => void discover()} disabled={loadingResources}>重新查找</button><button onClick={() => void selectResourceDirectory()} disabled={loadingResources}>选择目录…</button><button className="primary" disabled={loadingResources || !resourceRoot} onClick={() => void loadResources()}>{loadingResources ? '正在加载…' : '加载所选资源'}</button></div><Field label="试听模式"><select value={project.audio.mode} onChange={e => commit('更改试听模式', p => { p.audio.mode = e.target.value as 'vanilla' | 'studio'; })}><option value="vanilla">游戏预览</option><option value="studio">完整试听</option></select></Field><label className="checkbox" title={hrtfOptionHint(project)}><input type="checkbox" checked={project.audio.directional} onChange={e => commit('调整方向音频', p => { p.audio.directional = e.target.checked; })} /> 方向音频 / HRTF</label><Field label="导出采样率"><select value={project.audio.sampleRate} onChange={e => commit('调整采样率', p => { p.audio.sampleRate = +e.target.value; })}>{[44100, 48000, 96000].map(n => <option key={n} value={n}>{n.toLocaleString()} Hz</option>)}</select></Field></>}
      {settingsTab==='agent'&&window.desktop?.agent&&<AgentSettings savedProject={!!filePath} activityStore={activity} api={window.desktop.agent} state={agent.state} update={agent.update} project={project} track={track} engine={engine} message={setMessage} execute={(cmd,args)=>{if(runEditCommand(cmd,args)?.diffSummary.changed)setMessage(registry.get(cmd).title);}}/>}
      {settingsTab === 'keys' && <ShortcutSettings preset={preferences.preset} shortcuts={preferences.shortcuts} platform={shortcutPlatform} onChange={settings => setPrefs(settings)} />}
      {settingsTab === 'appearance' && <LiquidGlassAppearance appearance={preferences.appearance} quality={preferences.glassQuality} onQualityChange={glassQuality => setPrefs({ glassQuality })} onChange={appearance => setPrefs({ appearance })} />}
      {settingsTab === 'project' && <><Field label="作者"><CommitTextInput aria-label="作者" value={project.author} contextKey={`${editorDocumentKey}:author`} onPendingChange={pending => setNumberPending('project-author', pending)} onCommit={value => !!runEditCommand('project.setMeta',{author:value},'修改作者')} /></Field><Field label="说明"><CommitTextInput multiline aria-label="工程说明" value={project.description} contextKey={`${editorDocumentKey}:description`} onPendingChange={pending => setNumberPending('description', pending)} onCommit={value => !!runEditCommand('project.setMeta',{description:value},'修改工程说明')} /></Field><label className="checkbox" title="分享前请确认采样授权"><input type="checkbox" checked={portable} onChange={e => setPortable(e.target.checked)} /> 保存时嵌入采样</label><div className="button-row"><button onClick={() => void save(true)}>另存为 NBSX 工程…</button>{project.midi && <button onClick={() => void saveOriginalMidi()}>另存原始 MIDI…</button>}</div></>}
    </div></Modal>}
    {modal === 'drum-presets' && drumPresetTrackId && <DrumPresetDialog project={project} trackId={drumPresetTrackId} revision={revision}
      target={drumEditor?.target} loaded={id=>!!engine.bufferFor(id)}
      onStop={() => { drumPreview.current++; engine.stop(); }}
      onClose={() => { engine.stop(); setModal(null); }}
      onAudition={async preview => {
        const request = ++drumPreview.current;
        engine.stop();
        await ensurePreviewSamples();
        if (request === drumPreview.current) await engine.auditionProject(preview);
      }}
      onApply={(presets, presetId, baseRevision) => {
        if (session.revision !== baseRevision) throw new Error('工程已更改，请重新打开鼓组映射。');
        const change = (draft: Project) => {
          draft.drumPresets = presets;
          draft.tracks.find(item => item.id === drumPresetTrackId)!.drumPresetId = presetId;
        };
        const next = produce(projectRef.current, change);
        validateProject(next);
        commit('修改鼓组映射', change);
        engine.stop(); setModal(null); setMessage('鼓组映射已应用 · 可撤销');
      }} />}
    {modal === 'export' && <Modal title="导出" onClose={() => { if (!busy) setModal(null); }}><div className="modal-body">
      <p className="modal-intro">选择格式后直接导出，完整数据保留在 NBSX 工程中。</p>
      {project.tracks.some(track => track.drumPresetId) && <p className="field-hint">鼓组轨道的 MIDI、NBS 和 WAV 均导出实际映射子音符（含延迟）；源触发与共享预设保留在 NBSX。“另存原始 MIDI”保持导入原件。</p>}
      <div className="export-formats">{(['nbs', 'mid', 'wav'] as const).map(format => <button key={format} className={exportFormat === format ? 'active' : ''} onClick={() => changeExportOptions({ format })}><strong>{format.toUpperCase()}</strong><small>{format === 'nbs' ? 'Note Block Studio' : format === 'mid' ? '标准 MIDI' : '立体声音频'}</small></button>)}</div>
      {exportFormat === 'mid' && hasMutedNotes(project) && <p className="form-tip">标准 MIDI 不保存音符静音，导出时保留原力度。NBS 和 WAV 按试听结果排除静音音符。</p>}
      {exportFormat === 'mid' && project.regions.some(r=>r.muted) && <p className="form-tip">标准 MIDI 会保留静音片段的音符，不保存其静音状态。导出 NBS 或 WAV 可按试听结果排除这些片段。</p>}
        {exportFormat === 'nbs' && <>
        <div className="form-columns">
          <Field label="NBS 版本"><select aria-label="NBS 导出版本" value={nbsVersion} onChange={e => changeExportOptions({ nbsVersion: +e.target.value as 4 | 5 | 6 })}><option value="4">v4 · 广泛兼容</option><option value="5">v5 · 自定义乐器</option><option value="6">v6 · 新版乐器</option></select></Field>
          <Field label="TPS 换算预设"><select aria-label="NBS TPS 换算预设" value={nbsTempoPreset} onChange={e => changeExportOptions({ nbsTempoPreset: e.target.value as NbsTempoPreset })}><option value="bpm-7.5">BPM ÷ 7.5 · 150 BPM → 20 TPS</option><option value="bpm-5">BPM ÷ 5 · 100 BPM → 20 TPS</option></select></Field>
        </div>
        <p className="field-hint"><output aria-label="NBS 自动 TPS">{nbsTiming ? `${nbsTiming.bpm} BPM ÷ ${nbsTempoPreset === 'bpm-7.5' ? '7.5' : '5'} = ${nbsTiming.ticksPerSecond} TPS` : nbsTimingIssue}</output><br />每四分拍 {nbsTempoPreset === 'bpm-7.5' ? 8 : 12} tick，音符位置按 MIDI 刻度直接换算；不足一格时按 NBS 规则向前取整。起始 TPS 按文件格式保留两位小数。{project.tempos.length > 1 && '变速段使用 Tempo Changer，接收端需支持此功能。'}</p>
        {project.tracks.some(track => track.delay?.enabled) && <>
          <label className="checkbox">
            <input type="checkbox" checked={nbsEchoLayers} disabled={busy}
              onChange={event => changeExportOptions({ nbsEchoLayers: event.target.checked })} />
            分层导出回声
          </label>
          {nbsEchoLayers && <p className="field-hint">每轨按干声、回声 1、回声 2… 分层，同格重叠另加层。保留实际音量与声像。重新导入时可勾选「保留原始分层」。</p>}
        </>}
      </>}
      {exportFormat === 'wav' && <><label className="checkbox"><input type="checkbox" checked={exportContext.nativeAudio} disabled={!!nativeIssue} onChange={e => changeExportOptions({ nativeAudio: e.target.checked })} /> 使用已加载版本的原生 OpenAL 离线混音</label><p className="field-hint">{exportContext.nativeAudio ? '将使用原生 OpenAL 混音，音高遵循目标游戏的限制。' : '将使用 Web Audio 导出立体声 WAV，保留实际音高。'}{nativeIssue}</p></>}
      {currentExportError && <div className="export-report" role="alert"><strong><Warning size={15} /> 导出失败</strong><p className="error">{currentExportError}</p></div>}
      {!!exportIssues.length && <div className="export-report"><strong><Warning size={15} /> 导出转换提示</strong>{exportIssues.map((d, i) => <p className={d.severity} key={i}>{d.message}</p>)}</div>}
      <div className="button-row end"><button className="primary" disabled={busy} onClick={() => void finishExport()}>{busy ? exportSaving.current ? '正在保存…' : exportFormat === 'wav' ? '正在渲染…' : '正在导出…' : '导出文件…'}</button></div>
    </div></Modal>}
    {modal === 'community' && <CommunityDialog onClose={() => setModal(null)} />}
    {modal === 'help' && <Modal title="操作与工程提示" wide onClose={() => setModal(null)}><div className="modal-body"><p className="modal-intro">{APP_NAME} {APP_VERSION} · 独立音符盒编曲编辑器</p><p className="field-hint">非官方 Minecraft 产品，未经 Mojang 或 Microsoft 认可，也不与其关联。游戏素材的权利归相应权利人所有。代码许可与用户作品的权利分别适用。</p>
      <EditingGuide piano={focus==='piano'}
        paletteKey={displayShortcut(bindings['command-palette'],shortcutPlatform)}
        trackKey={displayShortcut(bindings['search-track'],shortcutPlatform)}
        find={term=>{setCommandExample(term);setModal('commands');}}/>
      <div className="help-grid"><p><b>绘制与选择</b><br />左键绘制 / 拖动，右键擦除<br />Ctrl / Cmd 拖框替换，Shift 追加选择</p><p><b>导航与缩放</b><br />滚轮上下滚动，Shift 滚轮左右滚动<br />Ctrl / Cmd 滚轮横向缩放，配合 Shift 纵向缩放<br />标题栏横向／纵向滑杆，点击轴名恢复默认<br />按住编曲时间尺拖动定位</p><p><b>编辑</b><br />Ctrl / Cmd + C、X、V 复制、剪切、粘贴当前区域所选<br />编曲区操作片段，钢琴区操作音符；Delete 删除<br />多片段粘贴：在标尺点播放头，按写入片段合并音符。保留分轨请在编曲区复制。<br />上下方向键移调，Shift 以八度移调<br />左右方向键按网格移动，Shift 按四分拍移动<br />关闭吸附时左右键移动 1 tick</p><p><b>片段与循环</b><br />空白拖框，Shift 点击增减片段选择<br />选好 MIDI 片段后按 Ctrl / Cmd + Enter 进入卷帘<br />拖动选区整组移动；独立复制后各自编辑<br />标尺上半部拖出循环，编辑 → 编排循环区段可全轨复制插入、移动、留白或合拢</p></div><div className="diagnostic-list"><h3>工程提示</h3>{diagnostics.length ? diagnostics.map((d, i) => <p className={d.severity} key={i}><span>{d.severity === 'warning' ? '△' : '·'}</span>{d.message}</p>) : <p>当前没有工程警告。</p>}</div>{diagnostics.some(d=>d.code==='pitch-range'||d.code==='nbs-key-range') && <p className="field-hint">旋律音符：在钢琴卷帘打开「编辑 → 按条件选择音符 → 超出原版音域」，可单独找 NBS 键位越界。鼓组和回声请检查映射与效果器。</p>}<p className="field-hint">拖入 MIDI、NBS、FLP 或 NBSX 文件即可打开。FL / Logic / NBS 基础快捷键可以在设置中修改。</p></div></Modal>}
    {modal === 'recovery' && recovery && <Modal title="发现恢复副本" onClose={() => setModal(null)}><div className="modal-body"><p>发现上次编辑留下的自动保存工程。载入后请另行保存。</p><div className="button-row end"><button onClick={() => void discardRecovery()}>丢弃恢复副本</button><button onClick={() => setModal(null)}>稍后处理</button><button className="primary" onClick={restoreRecovery}>载入恢复副本</button></div></div></Modal>}
  </div>;
}
