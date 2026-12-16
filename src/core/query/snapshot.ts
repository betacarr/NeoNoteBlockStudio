import { createMeterMap } from '../meter';
import { flattenNotes, projectDiagnostics } from '../project';
import { audioProfile } from '../../audio/profiles';
import { inNoteBlockRange } from '../instruments';
import { requireEdit } from '../session/origin';
import type { ProjectSession } from '../session/session';
import type { FlatNote, Project } from '../types';
import { lookup } from '../commands/command';
import { bool, num, obj, list, id, type JsonSchema, validateArgs } from '../commands/schema';
import { position, timeInput, toTick, type TimeInput } from '../commands/time-input';
import { gameTickPage } from './game-ticks';

export const rangeSchema = obj({ start: timeInput, end: timeInput });
const pageFields = { page: num(0, 1e9, true), limit: num(1, 2000, true) };
export const querySchemas: Record<string, JsonSchema> = {
  'query.summary': obj({}, pageFields),
  'project.getInfo': obj({}),
  'query.track': obj({ trackId: id }, pageFields),
  'query.regions': obj({}, { trackId: id, patternId: id, range: rangeSchema, ...pageFields }),
  'query.pattern': obj({ patternId: id }, { range: rangeSchema, ...pageFields }),
  'query.notes': obj(
    {},
    { trackId: id, range: rangeSchema, pitchRange: list(num(0, 127, true), 2, 2), instrument: id, ...pageFields },
  ),
  'query.gameTicks': obj(
    { targetTps: num(Number.MIN_VALUE, Number.MAX_VALUE) },
    { trackId: id, range: rangeSchema, collisionsOnly: bool, ...pageFields },
  ),
  'query.diagnostics': obj({}),
  'query.instruments': obj({}, pageFields),
  'query.selection': obj({}),
  'history.list': obj({}),
  'analysis.report': obj({}, { range: rangeSchema, tracks: list(id, 64), ...pageFields }),
  'query.soundfonts': obj({}),
  'query.presets': obj({ soundfontId: id }, pageFields),
};
export function tickRange(project: Project, range: { start: TimeInput; end: TimeInput }) {
  const start = toTick(project, range.start),
    end = toTick(project, range.end);
  requireEdit(end > start, 'VALIDATION_FAILED', '范围结束必须晚于开始');
  return { start, end };
}
export function pageOf<T>(items: readonly T[], a: { page?: number; limit?: number }) {
  const page = a.page ?? 0,
    limit = a.limit ?? 2000,
    offset = page * limit;
  return {
    page,
    limit,
    total: items.length,
    items: items.slice(offset, offset + limit),
    nextPage: offset + limit < items.length ? page + 1 : null,
  };
}
const flatCache = new WeakMap<Project, FlatNote[]>();
function occurrences(p: Project) {
  let notes = flatCache.get(p);
  if (!notes) {
    notes = flattenNotes(p, true);
    flatCache.set(p, notes);
  }
  return notes;
}
export function query(s: ProjectSession, name: string, input: unknown = {}) {
  requireEdit(Object.hasOwn(querySchemas, name), 'NOT_FOUND', '未知查询 ' + name);
  validateArgs(querySchemas[name], input);
  const a = input as {
    trackId: string;
    patternId: string;
    range?: { start: TimeInput; end: TimeInput };
    pitchRange?: number[];
    tracks?: string[];
    instrument?: string;
    targetTps: number;
    collisionsOnly?: boolean;
    page?: number;
    limit?: number;
  };
  const p = s.project,
    meter = createMeterMap(p),
    pos = (n: number) => position(meter, n),
    range = a.range && tickRange(p, a.range);
  let patternNames: Map<string, string> | undefined;
  const region = (r: Project['regions'][number]) => ({
    ...r,
    displayName: r.name ?? (patternNames ??= new Map(p.patterns.map((pat) => [pat.id, pat.name]))).get(r.patternId),
    start: pos(r.start),
    end: pos(r.start + r.length),
    offset: pos(r.offset),
    length: pos(r.length),
  });
  const occurrence = (n: FlatNote) => ({
    ...n,
    local: pos(n.tick),
    absolute: pos(n.absoluteTick),
    duration: pos(n.duration),
  });
  const clip = (c: NonNullable<Project['audioClips']>[number]) => ({
    id: c.id,
    trackId: c.trackId,
    name: c.name,
    start: pos(c.start),
    offsetSeconds: c.offsetSeconds,
    durationSeconds: c.durationSeconds,
    muted: !!c.muted,
  });
  const within = (tick: number) => !range || (tick >= range.start && tick < range.end);
  const info = {
    id: p.id,
    name: p.name,
    author: p.author,
    description: p.description,
    ppq: p.ppq,
    audio: p.audio,
    sessionId: s.sessionId,
    revision: s.revision,
  };
  switch (name) {
    case 'project.getInfo':
      return info;
    case 'query.summary': {
      const patterns = new Map(p.patterns.map((v) => [v.id, v.notes.length])),
        counts = new Map<string, { regions: number; notes: number }>();
      for (const r of p.regions) {
        let t = counts.get(r.trackId);
        if (!t) counts.set(r.trackId, (t = { regions: 0, notes: 0 }));
        t.regions++;
        t.notes += patterns.get(r.patternId) ?? 0;
      }
      const regions = pageOf(p.regions, a);
      return {
        ...info,
        tempos: p.tempos.map((t) => ({ ...t, ...pos(t.tick) })),
        timeSignatures: p.timeSignatures.map((t) => ({ ...t, ...pos(t.tick) })),
        tracks: p.tracks.map((t) => ({ ...t, ...(counts.get(t.id) ?? { regions: 0, notes: 0 }) })),
        regions: regions.items.map(region),
        regionCount: regions.total,
        nextPage: regions.nextPage,
        markers: p.markers?.map((m) => ({ ...m, ...pos(m.tick) })) ?? [],
        sections:
          p.sections?.map((v) => ({ ...v, start: pos(v.start), end: pos(v.start + v.length), length: pos(v.length) })) ?? [],
        cycle: p.cycle && { enabled: p.cycle.enabled, start: pos(p.cycle.start), end: pos(p.cycle.end) },
      };
    }
    case 'query.track': {
      const track = lookup(p.tracks, a.trackId),
        regions = pageOf(
          p.regions.filter((r) => r.trackId === track.id),
          a,
        ),
        clips = pageOf(
          (p.audioClips ?? []).filter((c) => c.trackId === track.id),
          a,
        );
      const notes = pageOf(
        occurrences(p).filter((n) => n.trackId === track.id),
        a,
      );
      return {
        track,
        notes: { ...notes, items: notes.items.map(occurrence) },
        regions: { ...regions, items: regions.items.map(region) },
        clips: { ...clips, items: clips.items.map(clip) },
      };
    }
    case 'query.regions': {
      if (a.trackId) lookup(p.tracks, a.trackId);
      if (a.patternId) lookup(p.patterns, a.patternId);
      const page = pageOf(
        p.regions.filter(
          (r) =>
            (!a.trackId || r.trackId === a.trackId) &&
            (!a.patternId || r.patternId === a.patternId) &&
            (!range || (r.start < range.end && r.start + r.length > range.start)),
        ),
        a,
      );
      return { ...page, items: page.items.map(region) };
    }
    case 'query.pattern': {
      const pat = lookup(p.patterns, a.patternId),
        page = pageOf(range ? pat.notes.filter((n) => within(n.tick)) : pat.notes, a);
      return {
        id: pat.id,
        name: pat.name,
        length: pos(pat.length),
        ...page,
        items: page.items.map((n) => ({ ...n, ...pos(n.tick), duration: pos(n.duration) })),
      };
    }
    case 'query.notes': {
      if (a.trackId) lookup(p.tracks, a.trackId);
      if (a.instrument) lookup(p.instruments, a.instrument);
      if (a.pitchRange) requireEdit(a.pitchRange[0] <= a.pitchRange[1], 'VALIDATION_FAILED', '音域顺序无效');
      const page = pageOf(
        occurrences(p).filter(
          (n) =>
            (!a.trackId || a.trackId === n.trackId) &&
            within(n.absoluteTick) &&
            (!a.instrument || n.effectiveInstrument === a.instrument) &&
            (!a.pitchRange || (n.midi >= a.pitchRange[0] && n.midi <= a.pitchRange[1])),
        ),
        a,
      );
      return {
        ...page,

        items: page.items.map(occurrence),
      };
    }
    case 'query.gameTicks': {
      if (a.trackId) lookup(p.tracks, a.trackId);
      return gameTickPage(p, occurrences(p), range, a);
    }
    case 'query.instruments':
      return pageOf(p.instruments, a);
    case 'query.selection':
      return s.selection;
    case 'query.diagnostics':
      return projectDiagnostics(p);
    case 'history.list': {
      const entries = (rows: typeof s.history.current) =>
        rows.map(({ label, origin, revision }) => ({ label, origin, revision }));
      return { undo: entries(s.history.current), redo: entries(s.future.current) };
    }
    case 'analysis.report': {
      const tracks = a.tracks && new Set(a.tracks);
      for (const id of tracks ?? []) lookup(p.tracks, id);
      const notes = flattenNotes(p).filter((n) => within(n.absoluteTick) && (!tracks || tracks.has(n.trackId))),
        levels = new Map<string, number>(),
        voices = new Map<number, number>(),
        roots = new Map(p.instruments.map((i) => [i.id, i.rootMidi]));
      let outside = 0;
      for (const n of notes) {
        if (!inNoteBlockRange(n.midi + n.detune / 100, roots.get(n.effectiveInstrument))) outside++;
        levels.set(n.trackId, Math.max(levels.get(n.trackId) ?? 0, n.gain * p.audio.masterGain));
        voices.set(n.absoluteTick, (voices.get(n.absoluteTick) ?? 0) + 1);
      }
      const limit = audioProfile(p.audio.profileId).voiceWarning;
      return {
        outside,
        voiceWarning: limit,
        peakSimultaneous: [...voices.values()].reduce((a, b) => Math.max(a, b), 0),
        nearLimitTicks: [...voices]
          .filter(([, v]) => v >= limit * 0.9)
          .slice(0, 2000)
          .map(([t, count]) => ({ ...pos(t), count })),
        gainOverUnity: [...levels].filter(([, v]) => v > 1).map(([trackId, gain]) => ({ trackId, gain })),
        diagnostics: projectDiagnostics(p),
      };
    }
    default:
      throw new Error('此查询需要已连接的桌面音色库');
  }
}
