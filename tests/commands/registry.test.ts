import { describe, expect, it } from 'vitest';
import { createProject, newNote, newTrack, validateProject } from '../../src/core/project';
import { openNbsx, saveNbsx } from '../../src/core/container';
import { registry } from '../../src/core/commands/registry';
import { ProjectSession } from '../../src/core/session/session';
import { projectIds } from '../../src/core/session/identity';
import { flattenNotes } from '../../src/core/project';
import { exportMidi } from '../../src/core/midi';
import { exportNbs } from '../../src/core/nbs';
import { parseMidi } from 'midi-file';

function fixture() {
  const p = createProject();
  const track = p.tracks[0],
    pattern = p.patterns[0],
    region = p.regions[0];
  track.id = region.trackId = 'track';
  pattern.id = region.patternId = 'pat';
  region.id = 'reg';
  pattern.notes = [{ ...newNote(120, 60), id: 'note' }];
  p.tracks.push({ ...newTrack('Audio'), id: 'audio', kind: 'audio' });
  p.assets.push({ id: 'sound', name: 'local', mime: 'audio/wav', data: 'AA==' });
  p.audioClips = [
    { id: 'clip', trackId: 'audio', assetId: 'sound', name: 'Take', start: 0, offsetSeconds: 0, durationSeconds: 0.2 },
  ];
  p.markers = [{ id: 'm', tick: 120, name: 'Verse' }];
  p.sections = [{ id: 's', start: 0, length: 480, name: 'A' }];
  p.tempos.push({ tick: 240, bpm: 80 });
  p.timeSignatures.push({ tick: 240, numerator: 3, denominator: 4 });
  p.cycle = { start: 0, end: 480, enabled: true };
  p.drumPresets = [{ id: 'preset', name: 'kit', mappings: [] }];
  return new ProjectSession(p);
}
const options = (s: ProjectSession) => ({ origin: 'agent' as const, sessionId: s.sessionId, baseRevision: s.revision });

it('changes the wet order through delay.set with one undo; invalid or locked changes cannot overwrite a track', () => {
  const s = fixture(), before = s.project;
  const set = (panMode: string) => s.execute('delay.set', {trackId:'track',patch:{panMode,panAmount:.4}}, options(s));
  set('center-right');
  expect(s.project.tracks[0].delay).toMatchObject({panMode:'center-right',panAmount:.4});
  const after=s.project;
  expect(()=>set('random')).toThrow();
  expect(s.project).toBe(after);
  s.undo(); expect(s.project).toBe(before);
  s.project.tracks[0].locked=true;
  expect(()=>set('left-right')).toThrow(expect.objectContaining({code:'LOCKED'}));
  expect(s.project).toBe(before); expect(s.project.tracks[0].delay).toBeUndefined();
});
const tid = { trackId: 'track' },
  rid = { regionId: 'reg' },
  pat = { patternId: 'pat' },
  notes = { ...pat, noteIds: ['note'] },
  clip = { clipId: 'clip' };
const cases: Record<string, object> = {
  'project.setMeta': { author: 'Ada' },
  'project.setAudio': { masterGain: 1.2 },
  'project.setPreviewBackend': { backend: 'soundfont' },
  'tempo.set': { bpm: 96 },
  'tempo.add': { at: 120, bpm: 100 },
  'tempo.remove': { at: 240 },
  'meter.add': { at: 480, numerator: 6, denominator: 8 },
  'meter.remove': { at: 240 },
  'track.create': { name: 'Keys' },
  'track.update': { ...tid, patch: { color: '#555' } },
  'track.delete': tid,
  'track.reorder': { ...tid, direction: 1 },
  'track.duplicate': tid,
  'track.setMonitor': { ...tid, backend: 'soundfont', bank: 128, program: 0 },
  'mixer.setTrack': { ...tid, patch: { volume: 3, pan: -0.25 } },
  'pattern.create': { name: 'B', length: { beats: 4 } },
  'pattern.rename': { ...pat, name: 'Repeat' },
  'pattern.setLength': { ...pat, length: 2000 },
  'region.rename': { ...rid, name: 'Verse', color: '#8a7' },
  'region.create': { ...tid, ...pat, start: 3840 },
  'region.move': { ...rid, start: '2:1:0' },
  'region.resize': { ...rid, length: 1000 },
  'region.setLoop': { ...rid, loop: true },
  'region.split': { ...rid, at: 240 },
  'region.duplicate': rid,
  'region.delete': rid,
  'region.makeUnique': rid,
  'note.add': { ...pat, notes: [{ tick: { seconds: 0.25 }, midi: 'C#4' }] },
  'note.update': { ...pat, updates: [{ noteId: 'note', patch: { midi: 'Db4', detune: 25 } }] },
  'note.delete': notes,
  'note.transpose': { ...notes, semitones: 2 },
  'note.quantize': { ...notes, step: 480 },
  'note.setVelocity': { ...notes, velocity: 0.3 },
  'note.humanize': { ...notes, seed: 42, ticks: 20, velocity: 0.1 },
  'audioClip.move': { ...clip, start: 1920 },
  'audioClip.trim': { ...clip, offsetSeconds: 0.05, durationSeconds: 0.1 },
  'audioClip.mute': { ...clip, muted: true },
  'audioClip.delete': clip,
  'delay.set': { ...tid, patch: { wet: 0.7 } },
  'delay.toggle': tid,
  'drum.applyPreset': { ...tid, presetId: 'preset' },
  'cycle.set': { start: 12, end: 360 },
  'cycle.toggle': {},
  'cycle.clear': {},
  'marker.create': { at: 240, name: 'B' },
  'marker.move': { markerId: 'm', at: 200 },
  'marker.rename': { markerId: 'm', name: 'B' },
  'marker.delete': { markerId: 'm' },
  'section.create': { start: 500, length: 500, name: 'B' },
  'section.rename': { sectionId: 's', name: 'Chorus' },
  'section.move': { sectionId: 's', start: 3840 },
  'section.duplicate': { sectionId: 's', start: 3840 },
  'section.delete': { sectionId: 's' },
  'section.setCycleTo': { sectionId: 's' },
};
describe('headless registry', () => {
  it('exercises every published edit schema', () =>
    expect(Object.keys(cases).sort()).toEqual(
      registry
        .list()
        .map((c) => c.id)
        .sort(),
    ));
  it.each(Object.entries(cases))(
    '%s validates, roundtrips, preserves unique IDs and rejects unknown fields',
    (cmd, args) => {
      const s = fixture(),
        before = s.project;
      expect(() => s.execute(cmd, { ...args, invalid: true }, options(s))).toThrow();
      expect(s.project).toBe(before);
      expect(s.revision).toBe(0);
      const result = s.execute(cmd, args, options(s));
      expect(result.ok).toBe(true);
      const ids = [...projectIds(openNbsx(saveNbsx(s.project)))];
      expect(new Set(ids).size).toBe(ids.length);
      if (result.diffSummary.changed) {
        expect(s.history.current).toHaveLength(1);
        s.undo();
        expect(s.project).toBe(before);
      }
    },
  );
  const guarded = Object.keys(cases).filter((k) =>
    /^(track\.(?!create)|mixer\.|pattern\.(?!create)|region\.|note\.|delay\.|drum\.|audioClip\.|section\.(move|duplicate|delete))/.test(
      k,
    ),
  );
  it.each(guarded)('%s guards locked owners', (cmd) => {
    const s = fixture();
    s.project.tracks.forEach((t) => (t.locked = true));
    expect(() => s.execute(cmd, cases[cmd], options(s))).toThrow(expect.objectContaining({ code: 'LOCKED' }));
    expect(s.revision).toBe(0);
  });
  it.each([
    ['note.transpose', { ...notes, semitones: 90 }],
    ['note.setVelocity', { ...notes, velocity: 1.1 }],
    ['note.add', { ...pat, notes: [{ tick: '1:20:0', midi: 'B12' }] }],
    ['region.resize', { ...rid, length: 0 }],
    ['mixer.setTrack', { ...tid, patch: { pan: 2 } }],
    ['meter.add', { at: 1, numerator: 4, denominator: 3 }],
    ['tempo.remove', { at: 0 }],
  ])('rolls back bounds errors in %s', (cmd, args) => {
    const s = fixture(),
      before = s.project;
    expect(() =>
      s.batch(
        [
          { cmd: 'project.setMeta', args: { name: 'provisional' } },
          { cmd: cmd as string, args },
        ],
        { ...options(s), label: 'atomic' },
      ),
    ).toThrow();
    expect(s.project).toBe(before);
    expect(s.history.current).toHaveLength(0);
  });
  it('protects every owner of a shared source and refuses stale note IDs', () => {
    const s = fixture(),
      t = { ...newTrack('shared'), locked: true };
    s.project.tracks.push(t);
    s.project.regions.push({ ...s.project.regions[0], id: 'shared', trackId: t.id });
    expect(() => s.execute('note.delete', notes, options(s))).toThrow(expect.objectContaining({ code: 'LOCKED' }));
    const distinct = s.execute('region.makeUnique', rid, options(s)).results[0].created![0];
    expect(distinct).not.toBe('pat');
    expect(() => s.execute('note.delete', { patternId: distinct, noteIds: ['note'] }, options(s))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });
  it('copies only the selected time window including timing and independent note identities', () => {
    const s = fixture();
    s.project.patterns[0].notes.push(newNote(720, 70));
    const source = s.project.regions[0];
    s.execute('section.duplicate', { sectionId: 's', start: 3840 }, options(s));
    expect(s.project.regions[0]).toBe(source);
    const events = flattenNotes(s.project).filter((n) => n.absoluteTick >= 3840);
    expect(events.map((n) => n.absoluteTick)).toEqual([3960]);
    expect(events[0].id).not.toBe('note');
    expect(s.project.tempos).toContainEqual({ tick: 4080, bpm: 80 });
    expect(s.project.timeSignatures).toContainEqual({ tick: 4080, numerator: 3, denominator: 4 });
    const exported = exportMidi(s.project);
    expect(
      parseMidi(exported.bytes)
        .tracks.flat()
        .filter((e) => e.type === 'marker'),
    ).toHaveLength(4);
    expect(exportNbs(s.project).diagnostics.some((d) => d.code === 'nbs-arrangement')).toBe(true);
  });
  it('repeats seeded humanization and handles successive commands on the same draft', () => {
    const s = fixture();
    s.execute('note.humanize', cases['note.humanize'], options(s));
    const note = s.project.patterns[0].notes[0];
    s.undo();
    s.batch(
      [
        { cmd: 'note.humanize', args: cases['note.humanize'] },
        { cmd: 'note.setVelocity', args: { ...notes, velocity: 0.45 } },
      ],
      { ...options(s), label: 'two edits' },
    );
    expect(s.project.patterns[0].notes[0]).toEqual({ ...note, velocity: 0.45 });
    validateProject(s.project);
  });
});
