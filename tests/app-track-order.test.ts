import { appCallback } from './helpers/app-session';
import { noteOnlyAppHarnessBoundaries } from './helpers/app-integration-boundaries';
import { applyNoteEdit } from '../src/core/note-edit';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { produce } from 'immer';
import { describe, expect, it, vi } from 'vitest';
import { projectFixture, normalized, roundtrip } from './helpers/track-project';
import { changeSelectedNotes, notesUnchanged } from '../src/core/editor-commands';
import { growEditedPattern, trimRegion } from '../src/core/editor-interaction';
import { normalizeEditorSelection, resolveEditorSelection, type EditorSelection } from '../src/core/editor-selection';
import { MAX_PROJECT_TICK, inspectorBeatTicks, noteTimingError, regionLengthError } from '../src/core/inspector-timing';
import { createMeterMap, patternOrigin } from '../src/core/meter';
import { newNote, newTrack, uid } from '../src/core/project';
import { moveRegion } from '../src/core/region-transfer';
import { filterTracks } from '../src/core/track-filter';
import { inspectTrackMove, moveTrackInView, allocateTrackMidiChannel } from '../src/core/track-management';
import type { Note, Project, Track } from '../src/core/types';

// Actual App callbacks/history/selection/number functions and rendered controls,
// with real Immer, track operations and complete NBSX serialization. Hooks,
// numeric flush and engine are inert boundaries; no GUI/keyboard/audio claim.
const source = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
function section(from: string, to: string) {
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`Track App boundary missing: ${from}`);
  return source.slice(start, end);
}
const callbacks = transformSync([
  section('  const selectionSnapshot =', '\n  const changeTrack ='),
  section('  function filterInstruments(', '\n  function selectMixerTrack('),
  section('  const changeRegion =', '\n  function moveNoteSelection('),
  section('  function adopt(', '\n  async function openBytes('),
  section('  function finishAudioTask(', '\n  async function importArrangementAudio('),
  section('  function undo()', '\n  function changeExportOptions('),
].join('\n'), { loader: 'ts', target: 'es2022' }).code;
const numberContextCode = section('  const numberContext = ', '\n  const liveNumberContext').slice('  const numberContext = '.length);
const trackMenu = transformSync(`return ${section("    { label: '轨道',", "\n    { label: '播放',").trim().replace(/,$/, '')};`, { loader: 'ts' }).code;
function control(label: string) {
  const at = source.indexOf(`<button aria-label="${label}"`), end = source.indexOf('</button>', at);
  if (at < 0 || end < 0) throw new Error(`Track control missing: ${label}`);
  return transformSync(`return ${source.slice(at, end + 9)};`, { loader: 'tsx', jsxFactory: 'element' }).code;
}
const controls = { up: control('上移当前轨道'), down: control('下移当前轨道') };
type Status = { hidden: boolean; upIssue: string; downIssue: string; deleteIssue: string; deleteDescription: string };
interface Api {
  addTrack(): void; moveCurrentTrack(direction: -1 | 1): void;
  trackControlState(project: Project, id: string, filter: string): Status;
  selectRegionGroup(ids: Set<string>, primary?: string): void; selectTrack(track: Track): void; filterInstruments(value: string): void;
  selectionSnapshot(project?: Project): EditorSelection; commit(label: string, change: (project: Project) => void, preserve?: boolean): void;
  setNumberPending(field: string, pending: boolean): void; commitNoteNumber(patch: Partial<Note>): boolean | void;
  undo(): void; redo(): void; adopt(project: Project): void;
  menu(): { items: { command: string; label: string; disabled?: boolean }[] };
  control(name: keyof typeof controls): { props: { disabled: boolean; title: string; onClick(): void } };
}
interface Entry { label: string; project: Project; selection: EditorSelection }
function fixture(project = projectFixture()) {
  const projectRef = { current: project }, savedSnapshot = { current: project as Project | undefined }, numberEditOwner = { current: { project, generation: 0 } };
  const history = { current: [] as Entry[] }, future = { current: [] as Entry[] };
  const state = { selectedTrack: project.tracks[2]?.id ?? project.tracks[0]?.id ?? '', selectedRegion: project.regions[2]?.id ?? project.regions[0]?.id ?? '',
    selectedRegions: new Set([project.regions[2]?.id ?? project.regions[0]?.id].filter((id): id is string => !!id)), selectedNotes: new Set<string>(),
    focus: 'arrangement' as EditorSelection['focus'], instrumentFilter: '', editorDocumentKey: 1, dirty: false, revision: 0, message: '', hasNumberDraft: false };
  const selectedRegionsRef = { current: state.selectedRegions }, instrumentFilterRef = { current: '' }, liveClipboardTarget: { current: unknown } = { current: undefined };
  const liveNumberContext = { current: '' }, numberDrafts = { current: new Set<string>() };
  const engine = { loadProjectSamples: vi.fn(async () => {}) }, stop = vi.fn(), finishHeld = { current: vi.fn() };
  const audioTask = { current: undefined as string | undefined }, audioImportGeneration = { current: 0 };
  const cancelAudioAssist = vi.fn(async () => true);
  const setAudioImport = vi.fn();
  const hooks: { flush(): boolean; inspected?(): void; noMove?: boolean; inspectionError?: string } = { flush: () => true };
  const flushActiveNumberInput = vi.fn(() => hooks.flush());
  const inspectMove = vi.fn((...args: Parameters<typeof inspectTrackMove>) => { const result = hooks.inspectionError ? { ok: false as const, reason: hooks.inspectionError } : inspectTrackMove(...args); hooks.inspected?.(); return result; });
  const move = vi.fn((...args: Parameters<typeof moveTrackInView>) => hooks.noMove ? false : moveTrackInView(...args));
  const allocate = vi.fn(allocateTrackMidiChannel);
  const set = <K extends keyof typeof state>(key: K) => (value: typeof state[K] | ((old: typeof state[K]) => typeof state[K])) => { state[key] = typeof value === 'function' ? (value as (old: typeof state[K]) => typeof state[K])(state[key]) : value; };
  function render(): Api {
    const project = projectRef.current, { track, region, pattern, notes: selected } = resolveEditorSelection(project, { trackId: state.selectedTrack, regionId: state.selectedRegion, noteIds: [...state.selectedNotes], focus: state.focus });
    const clipboardTarget = { documentKey: state.editorDocumentKey, focus: state.focus, trackId: state.selectedTrack, regionId: state.selectedRegion, regions: state.selectedRegions, notes: state.selectedNotes, filter: state.instrumentFilter };
    liveClipboardTarget.current = clipboardTarget; selectedRegionsRef.current = state.selectedRegions; instrumentFilterRef.current = state.instrumentFilter;
    const numberGeneration = numberEditOwner.current.generation;
    const numberContext = Function('useMemo', 'editorDocumentKey', 'project', 'numberGeneration', 'region', 'pattern', 'selectedNotes', `return ${numberContextCode}`)(
      (read:()=>string)=>read(), state.editorDocumentKey, project, numberGeneration, region, pattern, state.selectedNotes) as string; liveNumberContext.current = numberContext;
    const scope = { ...noteOnlyAppHarnessBoundaries(), recordDiagnostic: () => {}, audioDiagnosticSnapshot: () => ({}), signalLogged: { current: false }, ...state, project, projectRef, savedSnapshot, numberEditOwner, numberGeneration, numberContext, liveNumberContext, numberDrafts, track, region, pattern, selected,
      selectedRegionsRef, instrumentFilterRef, liveClipboardTarget, clipboardTarget, history, future, produce, normalizeEditorSelection, resolveEditorSelection, createMeterMap, patternOrigin,
      filterTracks, uid, newNote, newTrack, changeSelectedNotes, notesUnchanged, applyNoteEdit, growEditedPattern, trimRegion, moveRegion, MAX_PROJECT_TICK, inspectorBeatTicks, noteTimingError, regionLengthError,
      inspectTrackMove: inspectMove, moveTrackInView: move, allocateTrackMidiChannel: allocate,
      engine, stop, finishHeld, playbackMode: 'realtime', flushActiveNumberInput, setProject: vi.fn(), setSelectedTrack: set('selectedTrack'), setSelectedRegion: set('selectedRegion'), setSelectedRegions: set('selectedRegions'),
      setSelectedNotes: set('selectedNotes'), setFocus: set('focus'), setInstrumentFilter: set('instrumentFilter'), setDirty: set('dirty'), setRevision: set('revision'), setMessage: set('message'), setHasNumberDraft: set('hasNumberDraft'), setEditorDocumentKey: set('editorDocumentKey'),
      nbsTicket: { current: 0 }, setNbsImport: vi.fn(), flpOpenTicket: { current: 0 }, setFlpImport: vi.fn(), setModal: vi.fn(), setPianoViewRequest: vi.fn(), library: undefined, setFilePath: vi.fn(), setImportDiagnostics: vi.fn(), seek: vi.fn(),
      audioTask, audioImportGeneration, setAudioImport, setAudioDropOptions: vi.fn(), setAudioTarget: vi.fn(), setChordEditTarget: vi.fn(), setChordSelection: vi.fn(),
      window: { desktop: { cancelAudioAssist } },
    };
    const api = appCallback(scope, `${callbacks}\nreturn {addTrack,moveCurrentTrack,trackControlState,selectRegionGroup,selectTrack,filterInstruments,selectionSnapshot,commit,setNumberPending,commitNoteNumber,undo,redo,adopt};`) as Api;
    const ui = { ...scope, ...api, bindings: {}, trackManagement: api.trackControlState(project, state.selectedTrack, state.instrumentFilter), element: (_type: unknown, props: unknown) => ({ props }) };
    api.menu = () => Function(...Object.keys(ui), trackMenu)(...Object.values(ui)); api.control = name => Function(...Object.keys(ui), controls[name])(...Object.values(ui));
    return api;
  }
  const group = (ids = ['region-0', 'region-2', 'region-4'], primary = 'region-2') => render().selectRegionGroup(new Set(ids), primary);
  const redoMarker = () => { render().commit('future', p => { p.author = 'future'; }); render().undo(); };
  return { project, projectRef, savedSnapshot, numberEditOwner, history, future, state, selectedRegionsRef, instrumentFilterRef, liveClipboardTarget, numberDrafts,
    engine, stop, finishHeld, hooks, flushActiveNumberInput, inspectMove, move, allocate, audioTask, audioImportGeneration, cancelAudioAssist, setAudioImport, render, group, redoMarker };
}

describe('Actual App visible-track ordering and complete historical selection', () => {
  it.each([-1, 1] as const)('swaps only visible neighbors in direction %s, retaining group/primary/notes and pinning old implicit MIDI channels', direction => {
    const t = fixture(); t.project.tracks[2].locked = true; t.project.tracks[4].locked = true; t.group(); t.state.focus = 'piano'; t.state.selectedNotes = new Set(['note-2']); t.render().filterInstruments('harp');
    const before = structuredClone(t.project), selection = t.render().selectionSnapshot(); expect(t.render().control(direction < 0 ? 'up' : 'down').props.disabled).toBe(false);
    t.render().moveCurrentTrack(direction); const next = t.projectRef.current, expected = structuredClone(before), other = direction < 0 ? 0 : 4;
    expected.tracks[2].midiChannel = 2; expected.tracks[other].midiChannel = other; [expected.tracks[2], expected.tracks[other]] = [expected.tracks[other], expected.tracks[2]];
    expect(normalized(next)).toEqual(normalized(expected)); expect(next.tracks[1]).toEqual(before.tracks[1]); expect(next.tracks[3]).toEqual(before.tracks[3]);
    expect(t.render().selectionSnapshot()).toEqual(selection); expect(t.state.instrumentFilter).toBe('harp'); expect(t.history.current).toHaveLength(1); roundtrip(next);
    expect(t.stop).not.toHaveBeenCalled(); expect(t.finishHeld.current).not.toHaveBeenCalled(); expect(t.engine.loadProjectSamples).not.toHaveBeenCalled();
    t.render().undo(); expect(t.projectRef.current).toBe(t.project); expect(t.render().selectionSnapshot()).toEqual(selection);
    t.render().redo(); expect(t.projectRef.current).toBe(next); expect(t.render().selectionSnapshot()).toEqual(selection); roundtrip(next);
  });

  it('keeps boundary and hidden order commands out of history and preserves redo', () => {
    const t = fixture(); t.group(['region-0'], 'region-0'); t.render().filterInstruments('harp'); t.redoMarker(); const redo = t.future.current;
    expect(t.render().control('up').props.disabled).toBe(true); t.render().moveCurrentTrack(-1); expect(t.projectRef.current).toBe(t.project); expect(t.future.current).toBe(redo);
    t.group(['region-4'], 'region-4'); expect(t.render().control('down').props.disabled).toBe(true); t.render().moveCurrentTrack(1); expect(t.future.current).toBe(redo);
    t.render().filterInstruments('bass'); for (const name of ['up', 'down'] as const) { expect(t.render().control(name).props.disabled).toBe(true); expect(t.render().control(name).props.title).toContain('隐藏'); }
    t.render().moveCurrentTrack(-1); t.render().moveCurrentTrack(1); expect(t.projectRef.current).toBe(t.project); expect(t.future.current).toBe(redo);
  });
});

describe('Actual App track commands: drafts, live ownership, channel allocation and UI', () => {
  it.each(['up', 'down', 'add'] as const)('blocks %s before inspection/allocation when a number draft is invalid', action => {
    const t = fixture(); t.redoMarker(); const redo = t.future.current, selected = t.render().selectionSnapshot(); t.numberDrafts.current.add('velocity'); t.hooks.flush = () => false;
    const api = t.render(); if (action === 'up') api.moveCurrentTrack(-1); else if (action === 'down') api.moveCurrentTrack(1); else api.addTrack();
    expect(t.projectRef.current).toBe(t.project); expect(t.future.current).toBe(redo); expect(t.render().selectionSnapshot()).toEqual(selected); expect(t.inspectMove).not.toHaveBeenCalled(); expect(t.allocate).not.toHaveBeenCalled(); expect(t.state.message).toContain('输入');
  });

  it('adds from the latest track/meter snapshot and allocates an unused MIDI channel after a valid flush', () => {
    const t = fixture(); const api = t.render(); api.setNumberPending('number', true);
    t.hooks.flush = () => { api.commit('valid numeric boundary', p => { p.ppq = 960; p.timeSignatures = [{ tick: 0, numerator: 7, denominator: 8 }]; p.tracks[2].instrumentId = 'flute'; p.tracks[2].midiChannel = 5; p.tracks.push({ ...newTrack('Newly recorded track'), id: 'fresh-track', midiChannel: 6 }); }); api.setNumberPending('number', false); return true; };
    api.addTrack(); const next = t.projectRef.current, added = next.tracks.at(-1)!, region = next.regions.at(-1)!, pattern = next.patterns.at(-1)!;
    expect(added).toMatchObject({ name: '轨道 7', instrumentId: 'flute', midiChannel: 2 }); expect(region).toMatchObject({ trackId: added.id, start: 0, offset: 0, length: 3360, loop: false }); expect(pattern).toMatchObject({ length: 3360, notes: [] });
    expect(t.allocate.mock.calls[0][0].tracks).toHaveLength(6); expect(t.state.selectedTrack).toBe(added.id); expect(t.state.selectedRegions).toEqual(new Set([region.id])); expect(t.history.current).toHaveLength(2); roundtrip(next);
  });

  it('creates an explicit channel-zero track from an empty project', () => {
    const project = projectFixture(); project.tracks = []; project.regions = []; project.patterns = []; const t = fixture(project); t.render().addTrack();
    expect(t.projectRef.current.tracks[0]).toMatchObject({ midiChannel: 0, instrumentId: 'harp' }); expect(t.state.selectedTrack).toBe(t.projectRef.current.tracks[0].id); expect(t.history.current).toHaveLength(1); roundtrip(t.projectRef.current);
  });

  it('rejects old project/generation, track/group/filter selection and same-ID adoption callbacks without writing into a new document', () => {
    const t = fixture(), old = t.render(); old.commit('metadata', p => { p.author = 'changed'; }); old.moveCurrentTrack(-1); old.addTrack(); expect(t.projectRef.current.tracks).toHaveLength(5);
    t.render().undo(); const redo = t.future.current; old.moveCurrentTrack(-1); expect(t.projectRef.current).toBe(t.project); expect(t.future.current).toBe(redo);
    const targetOld = t.render(); t.group(['region-4'], 'region-4'); targetOld.moveCurrentTrack(-1); targetOld.addTrack(); expect(t.projectRef.current).toBe(t.project);
    const filterOld = t.render(); t.render().filterInstruments('harp'); filterOld.moveCurrentTrack(-1); expect(t.projectRef.current).toBe(t.project);
    const adoptOld = t.render(), reopened = structuredClone(t.project); t.hooks.flush = () => { adoptOld.adopt(reopened); return true; }; adoptOld.addTrack();
    expect(t.projectRef.current).toBe(reopened); expect(reopened.tracks).toHaveLength(5); expect(t.history.current).toEqual([]); expect(t.liveClipboardTarget.current).toBeUndefined();
  });

  it('cancels a running audio task when adopting another copy of the same document', () => {
    const t = fixture();
    const next = structuredClone(t.project);
    t.audioTask.current = 'tempo-check';
    t.audioImportGeneration.current = 3;

    t.render().adopt(next);

    expect(t.projectRef.current).toBe(next);
    expect(t.cancelAudioAssist).toHaveBeenCalledExactlyOnceWith('tempo-check');
    expect(t.audioTask.current).toBeUndefined();
    expect(t.audioImportGeneration.current).toBe(4);
    expect(t.setAudioImport).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('rechecks owner after inspection and preserves redo when the actual mutator rejects or no-ops', () => {
    const t = fixture(); t.redoMarker(); const redo = t.future.current; t.hooks.inspected = () => { t.numberEditOwner.current = { ...t.numberEditOwner.current, generation: t.numberEditOwner.current.generation + 1 }; };
    t.render().moveCurrentTrack(-1); expect(t.move).not.toHaveBeenCalled(); expect(t.projectRef.current).toBe(t.project); expect(t.future.current).toBe(redo);
    t.hooks.inspected = undefined; t.hooks.noMove = true; t.render().moveCurrentTrack(-1);
    expect(t.projectRef.current).toBe(t.project); expect(t.future.current).toBe(redo); expect(t.state.selectedTrack).toBe('track-2'); expect(t.history.current).toEqual([]);
    t.hooks.inspectionError = 'Fixture prospective save exceeds its byte budget'; t.render().moveCurrentTrack(-1); expect(t.state.message).toContain('byte budget'); expect(t.future.current).toBe(redo);
  });

  it('renders ordering controls and dispatches the menu command for the same edit', () => {
    const t = fixture(), api = t.render();
    const items=api.menu().items;
    expect(items.map(item => item.command)).toEqual(['add-track', 'add-drum-track', 'drum-steps', 'track-up', 'track-down', 'delete-track', 'search-track']);
    expect(items.at(-1)).toMatchObject({label:'搜索并选择轨道…',separatorBefore:true,disabled:false});
    api.control('up').props.onClick(); expect(t.history.current).toHaveLength(1);
    const bindings = section('  commands.current =', '\n  const bindings ='); expect(bindings).toContain("'track-up': () => moveCurrentTrack(-1)"); expect(bindings).toContain("'track-down': () => moveCurrentTrack(1)");
    expect(section('    const onSpaceDown =', '\n    const onKeyDown =')).toContain('commands.current.play?.()');
    expect(t.inspectMove).toHaveBeenCalledOnce(); expect(t.stop).not.toHaveBeenCalled();
  });
});
