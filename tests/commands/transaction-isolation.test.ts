import { expect, it } from 'vitest';
import { createDefaultDelay } from '../../src/core/delay';
import { exportMidi } from '../../src/core/midi';
import { createProject, newTrack, validateProject } from '../../src/core/project';
import { ProjectSession } from '../../src/core/session/session';

const options = (s: ProjectSession) => ({
  origin: 'agent' as const, sessionId: s.sessionId, baseRevision: s.revision, label: 'test',
});

it('isolates track.duplicate from delay.toggle later in the same batch', () => {
  const p = createProject(), track = p.tracks[0];
  track.delay = { ...createDefaultDelay(), enabled: true };
  track.monitor = { backend: 'soundfont', program: 5 };
  const s = new ProjectSession(p);
  s.batch([
    { cmd: 'track.duplicate', args: { trackId: track.id } },
    { cmd: 'delay.toggle', args: { trackId: track.id } },
  ], options(s));
  const [original, copy] = s.project.tracks;
  expect(original.delay?.enabled).toBe(false);
  expect(copy.delay?.enabled).toBe(true);
  expect(copy.monitor).toEqual(original.monitor);
  expect(copy.monitor).not.toBe(original.monitor);
});

it('reports a new top-level field during dry run and commit', () => {
  const s = new ProjectSession(createProject());
  const commands = [{ cmd: 'marker.create', args: { at: 0, name: 'Start' } }];
  expect(s.batch(commands, { ...options(s), dryRun: true }).diffSummary.fields).toContain('markers');
  expect(s.project.markers).toBeUndefined();
  expect(s.batch(commands, options(s)).diffSummary.fields).toContain('markers');
});

function audioProject() {
  const p = createProject();
  p.tracks.push({ ...newTrack('Audio'), id: 'audio', kind: 'audio' });
  p.assets.push({ id: 'asset', mime: 'audio/wav', name: 'fixture', data: 'AA==' });
  p.audioClips = [{
    id: 'source', name: 'source', trackId: 'audio', assetId: 'asset', start: 0, offsetSeconds: 0, durationSeconds: 1,
    analysis: {
      id: 'analysis', name: 'test', sourceAssetId: 'asset', sampleRate: 48000, frames: 48000, duration: 1,
      bpm: 120, firstBeat: 0, beats: [0], chords: [], stems: [], model: { id: 'test', version: '1' },
      loop: { enabled: false, start: 0, end: 1 },
    },
  }];
  p.sections = [{ id: 's', name: 'cut', start: 0, length: p.ppq }];
  return p;
}

it('remaps even a forward separation reference and clones analysis deeply', () => {
  const p = audioProject();
  p.audioClips!.unshift({ ...p.audioClips![0], id: 'stem', analysis: undefined,
    separation: { role: 'test', model: 'test', sourceClipId: 'source' } });
  const s = new ProjectSession(p);
  s.execute('track.duplicate', { trackId: 'audio' }, options(s));
  const [stem, source, copiedStem, copiedSource] = s.project.audioClips!;
  expect(copiedStem.separation?.sourceClipId).toBe(copiedSource.id);
  expect(stem.separation?.sourceClipId).toBe(source.id);
  expect(copiedSource.analysis!.beats).not.toBe(source.analysis!.beats);
});

it('drops sub-microsecond tails, reports deleted clips and preserves the detached group', () => {
  const p = audioProject();
  p.audioClips![0].durationSeconds = 0.5000004;
  p.tracks.push({ ...newTrack('Group'), kind: 'audio', id: 'g', audioGroup: { sourceClipId: 'source', collapsed: true } },
    { ...newTrack('Child'), kind: 'audio', parentTrackId: 'g' });
  const s = new ProjectSession(p);
  const result = s.execute('section.delete', { sectionId: 's' }, options(s));
  expect(result.results[0].removed).toContain('source');
  expect(s.project.audioClips).toEqual([]);
  expect(s.project.tracks.find(t => t.id === 'g')!.audioGroup).toEqual({ sourceClipId: '', collapsed: true });
  validateProject(s.project);
});

it('keeps independent analysis for both pieces after cutting out the middle', () => {
  const p = audioProject();
  p.sections![0].start = p.ppq / 2;
  const s = new ProjectSession(p);
  const result = s.execute('section.delete', { sectionId: 's' }, options(s));
  const [left, right] = s.project.audioClips!;
  expect(result.results[0].created).toContain(right.id);
  expect(left.durationSeconds).toBeCloseTo(0.25);
  expect(right.offsetSeconds).toBeCloseTo(0.75);
  expect(right.analysis!.model).not.toBe(left.analysis!.model);
});

it('warns about region color alone in a legacy MIDI project', () => {
  const p = createProject();
  p.provenance = { kind: 'midi', filename: 'empty.mid', metadata: { midi: { header: {}, tracks: [] } } };
  p.regions[0].color = '#123456';
  expect(exportMidi(p).diagnostics.map(d => d.code)).toContain('midi-arrangement');
});
