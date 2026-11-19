import { describe, expect, it, vi } from 'vitest';
import { commitProjectEdit, stepEditHistory, type HistoryEntry } from '../src/core/edit-history';
import { normalizeEditorSelection, type EditorSelection } from '../src/core/editor-selection';
import { executeTrackDelete } from '../src/core/track-delete-command';
import type { Project } from '../src/core/types';
import { normalized, projectFixture, roundtrip } from './helpers/track-project';

function editor(initial = projectFixture(), regionIds = ['region-0', 'region-2', 'region-4'], primary = 'region-2') {
  let project = initial;
  let selection = normalizeEditorSelection(project, { regionId: primary, regionIds, noteIds: [], focus: 'arrangement' });
  const history = { current: [] as HistoryEntry[] }, future = { current: [] as HistoryEntry[] };
  const snapshot = () => selection;
  function commit(label: string, change: (draft: Project) => void) {
    project = commitProjectEdit(history, future, project, snapshot, label, change);
    return project;
  }
  function restoreSelection(current: Project, saved: EditorSelection) {
    selection = normalizeEditorSelection(current, saved);
  }
  function step(from: typeof history, to: typeof history) {
    const entry = stepEditHistory(from, to, project, snapshot);
    if (entry) { project = entry.project; restoreSelection(project, entry.selection); }
  }
  function remove(explicitId?: string, filter = '', current = () => true, flush = () => true) {
    return executeTrackDelete(() => flush() ? { snapshot: project, targetTrackId: selection.trackId, filter, current } : undefined,
      explicitId, { selectionSnapshot: snapshot, commit, restoreSelection });
  }
  return { get project() { return project; }, get selection() { return selection; },
    history, future, remove, commit, restoreSelection, undo: () => step(history, future), redo: () => step(future, history) };
}

describe('track deletion command', () => {
  it('deletes the current track in one transaction, pins MIDI channels and restores both selections', () => {
    const before = projectFixture(), e = editor(before), saved = e.selection;
    expect(e.remove(undefined, 'harp').ok).toBe(true);
    const expected = structuredClone(before);
    expected.tracks.splice(2, 1); expected.tracks[2].midiChannel = 3; expected.tracks[3].midiChannel = 4;
    expected.regions.splice(2, 1); expected.patterns.splice(2, 1);
    const after = e.project, selected = e.selection;
    expect(normalized(after)).toEqual(normalized(expected));
    expect(selected).toMatchObject({ regionIds: ['region-0','region-4'], regionId: 'region-4', trackId: 'track-4', noteIds: [] });
    expect(e.history.current).toHaveLength(1);
    e.undo(); expect(e.project).toBe(before); expect(e.selection).toEqual(saved);
    e.redo(); expect(e.project).toBe(after); expect(e.selection).toEqual(selected); roundtrip(e.project);
  });

  it('keeps shared sources, locked tracks and hidden members of a surviving selection', () => {
    const p = projectFixture(); p.regions[2].patternId = 'pattern-0'; p.patterns.splice(2, 1); p.tracks[0].locked = true;
    const e = editor(p, ['region-0', 'region-1', 'region-2']);
    e.remove(undefined, 'harp');
    expect(e.project.patterns).toEqual(p.patterns);
    expect(e.project.tracks.map(t => t.id)).toEqual(['track-0','track-1','track-3','track-4']);
    expect(e.project.regions.map(r => r.id)).toEqual(['region-0','region-1','region-3','region-4']);
    expect(e.selection).toMatchObject({ regionId:'region-0', regionIds:['region-0','region-1'] });
    roundtrip(e.project);
  });

  it('prefers an explicit target and keeps a surviving primary and its notes', () => {
    const e = editor();
    e.restoreSelection(e.project, { regionId:'region-0', regionIds:['region-0','region-2'], noteIds:['note-0'], focus:'piano' });
    e.remove('track-2');
    expect(e.project.tracks.some(t => t.id === 'track-2')).toBe(false);
    expect(e.selection).toEqual({ trackId:'track-0', regionId:'region-0', regionIds:['region-0'], noteIds:['note-0'], focus:'piano' });
  });

  it('retains hidden surviving members without selecting an unrelated visible region', () => {
    const e = editor(projectFixture(), ['region-1','region-2']); e.remove(undefined,'harp');
    expect(e.selection).toMatchObject({ trackId:'track-1', regionId:'region-1', regionIds:['region-1'] });
  });

  it('selects the nearest visible track when the group is empty, preferring the next on a tie', () => {
    const e = editor(projectFixture(), ['region-2']); e.remove(undefined,'harp');
    expect(e.selection).toMatchObject({ trackId:'track-4', regionId:'region-4', regionIds:['region-4'] });
  });

  it('falls back to an empty global neighbor when the filter has no surviving tracks', () => {
    const p = projectFixture(); p.tracks.forEach((t,i) => { t.instrumentId = i === 2 ? 'bass' : 'harp'; });
    p.regions.splice(3,1); p.patterns.splice(3,1);
    const e = editor(p, ['region-2']); e.remove(undefined,'bass');
    expect(e.selection).toEqual({ trackId:'track-3', regionIds:[], noteIds:[], focus:'arrangement' }); roundtrip(e.project);
  });

  it('round-trips an empty project and restores the final track with its selected notes', () => {
    const p = projectFixture(); p.tracks.length = p.patterns.length = p.regions.length = 1;
    const e = editor(p, ['region-0'], 'region-0');
    e.restoreSelection(p, { ...e.selection, noteIds:['note-0'], focus:'piano' });
    const saved = e.selection; e.remove();
    expect(e.project).toMatchObject({ tracks:[], regions:[], patterns:[], assets:p.assets, instruments:p.instruments, midi:p.midi });
    expect(e.selection).toEqual({regionIds:[], noteIds:[], focus:'piano'}); roundtrip(e.project);
    e.undo(); expect(e.project).toBe(p); expect(e.selection).toEqual(saved);
    e.redo(); expect(e.project.tracks).toEqual([]);
  });

  it('restores the audio group, child mix and clip references through undo and redo', () => {
    const p = projectFixture(); p.regions = p.regions.slice(0,2);
    for (const track of p.tracks.slice(2)) track.kind = 'audio';
    p.tracks[2].audioGroup = { sourceClipId:'historical-source', collapsed:true };
    p.tracks[3].parentTrackId = p.tracks[4].parentTrackId = 'track-2';
    p.tracks[3].muted = true; p.tracks[4].solo = true;
    p.audioClips = ['track-3','track-4'].map((trackId,i) => ({id:`audio-${i}`,trackId,assetId:'portable',name:'stem',start:960,offsetSeconds:0,durationSeconds:2}));
    const e = editor(p); e.restoreSelection(p, { audioClipIds:['audio-0','audio-1'], audioClipId:'audio-1', noteIds:[], focus:'arrangement' });
    const selected = e.selection; e.remove('track-2');
    const after = e.project; expect(after.tracks.map(t=>t.id)).toEqual(['track-0','track-1']);
    expect(after.audioClips).toEqual([]); expect(after.assets).toEqual(p.assets); expect(e.history.current).toHaveLength(1);
    e.undo(); expect(e.project).toBe(p); expect(e.selection).toEqual(selected); roundtrip(e.project);
    e.redo(); expect(e.project).toBe(after); roundtrip(after);
  });

  it.each(['missing','hidden','locked','expired','expired after inspection'] as const)('preserves project, selection and redo for a %s target', reason => {
    const p = projectFixture(); p.tracks[2].locked = reason === 'locked';
    const e = editor(p); e.commit('future edit', draft => { draft.author = 'future'; }); e.undo();
    const saved = e.selection, redo = [...e.future.current];
    const current = vi.fn(() => reason !== 'expired');
    if (reason === 'expired after inspection') current.mockReturnValueOnce(true).mockReturnValue(false);
    const result = e.remove(reason === 'missing' ? 'missing' : 'track-2', reason === 'hidden' ? 'bass' : '', current);
    expect(result.ok).toBe(false); expect(e.project).toBe(p); expect(e.selection).toBe(saved);
    expect(e.history.current).toEqual([]); expect(e.future.current).toEqual(redo);
  });

  it('rejects an unfinished input before creating a deletion transaction', () => {
    const e = editor(), original = e.project, saved = e.selection;
    const current = vi.fn(() => true);
    expect(e.remove(undefined, '', current, () => false).ok).toBe(false);
    expect(current).not.toHaveBeenCalled();
    expect(e.project).toBe(original); expect(e.selection).toBe(saved); expect(e.history.current).toEqual([]);
  });

  it('undoes deletion to the freshly committed numeric edit', () => {
    const e = editor();
    let edited = e.project;
    e.remove(undefined, '', () => true, () => {
      edited = e.commit('编辑力度', p => { p.patterns[2].notes[0].velocity = .25; });
      return true;
    });
    expect(e.history.current).toHaveLength(2);
    e.undo(); expect(e.project).toBe(edited); expect(e.project.patterns[2].notes[0].velocity).toBe(.25);
    roundtrip(e.project);
  });
});
