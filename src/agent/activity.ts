import type { ActivityEntry, NoteChange } from './activity-types';
import { activityPayload, activityText } from './activity-payload';
import type { AgentRequestContext, Reply, Request } from './protocol';
import { registry } from '../core/commands/registry';
import { toTick, type TimeInput } from '../core/commands/time-input';
import { notePropertiesEqual } from '../core/editor-commands';
import { tickRange } from '../core/query/snapshot';
import { createTempoMap } from '../core/time';
import type { BatchTrace, ProjectSession } from '../core/session/session';
import type { Note, Project, Region, Tempo, TimeSignature } from '../core/types';

const MAX_CHANGES = 256;
const MAX_DETAILS = 80;
const MAX_GAME_POINTS = 512;
const titles = new Map(registry.list().map(({ id, title }) => [id, title]));
const actionTitles: Record<string, string> = {
  transact: '批量编辑', subscribe: '订阅工程变更',
  'commands.list': '读取命令列表', 'project.getInfo': '读取工程信息', 'query.summary': '读取工程概况',
  'query.track': '查看轨道', 'query.regions': '查看片段', 'query.pattern': '查看片段源',
  'query.notes': '查看音符', 'query.gameTicks': '检查游戏刻', 'query.diagnostics': '查看工程诊断',
  'query.instruments': '查看乐器', 'query.selection': '读取选区', 'query.soundfonts': '查看音色库',
  'query.presets': '查看音色预设', 'analysis.report': '分析声音', 'history.list': '读取编辑历史',
  'history.undo': '撤销编辑', 'history.redo': '重做编辑', 'selection.set': '设置选区', 'view.reveal': '定位选区',
  'transport.play': '开始播放', 'transport.stop': '停止播放', 'transport.seek': '移动播放头',
  'transport.audition': '试听范围', 'project.save': '保存工程', 'project.saveAs': '另存工程',
  'export.nbs': '导出 NBS', 'export.midi': '导出 MIDI', 'render.pianoRollImage': '渲染钢琴卷帘图',
  'render.audio': '渲染音频', 'render.stems': '渲染分轨', 'render.read': '读取审阅资源',
};
const titleOf = (command: string) => titles.get(command) ?? (Object.hasOwn(actionTitles, command) ? actionTitles[command] : command);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown) => typeof value === 'string' ? value : undefined;
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const nameOf = (label: string, name: string | undefined) => name ? label + '「' + activityText(name, 120) + '」' : label;
const only = <T,>(values: ReadonlySet<T>) => values.size === 1 ? values.values().next().value : undefined;

function categoryOf(method: Request['method'], command: string): ActivityEntry['category'] {
  if (method === 'query') return 'query';
  if (method === 'subscribe') return 'connection';
  if (method === 'transact') return 'edit';
  if (command.startsWith('transport.')) return 'playback';
  if (/^(render\.|export\.|project\.save)/.test(command)) return 'file';
  return 'edit';
}

function requestRange(project: Project, args: Record<string, unknown>): ActivityEntry['range'] {
  try {
    const range = args.range ? record(args.range) : args;
    if (range.start !== undefined && range.end !== undefined)
      return tickRange(project, { start: range.start as TimeInput, end: range.end as TimeInput });
    if (args.at !== undefined) {
      const start = toTick(project, args.at as TimeInput);
      return { start, end: start };
    }
  } catch {
    // Invalid timing is reported by dispatch. The activity remains visible.
  }
}

function describeTargets(project: Project, args: Record<string, unknown>) {
  const named: string[] = [];
  const regionId = string(args.regionId);
  const clipId = string(args.clipId ?? args.audioClipId);
  const region = regionId ? project.regions.find((r) => r.id === regionId) : undefined;
  const clip = clipId ? project.audioClips?.find((c) => c.id === clipId) : undefined;
  const trackId = string(args.trackId) ?? region?.trackId ?? clip?.trackId;
  const patternId = string(args.patternId) ?? region?.patternId;
  if (trackId) named.push(nameOf('轨道', project.tracks.find((t) => t.id === trackId)?.name ?? trackId));
  if (regionId) named.push(nameOf('片段', region?.name ?? project.patterns.find((p) => p.id === patternId)?.name ?? regionId));
  else if (patternId) named.push(nameOf('片段源', project.patterns.find((p) => p.id === patternId)?.name ?? patternId));
  if (clipId) named.push(nameOf('音频片段', clip?.name ?? clipId));
  const markerId = string(args.markerId), sectionId = string(args.sectionId);
  if (markerId) named.push(nameOf('定位标记', project.markers?.find((m) => m.id === markerId)?.name ?? markerId));
  if (sectionId) named.push(nameOf('区段', project.sections?.find((s) => s.id === sectionId)?.name ?? sectionId));
  if (typeof args.name === 'string' && !named.length) named.push(activityText(args.name, 120));
  if (Array.isArray(args.tracks) && args.tracks.length) named.push(args.tracks.length + ' 条轨道');
  return { named, trackId: activityId(trackId), regionId: activityId(regionId), patternId: activityId(patternId) };
}

// Loaded project IDs are valid locators. Limit foreign IDs before retaining a failed request.
const activityId = (id: string | undefined) => id && activityText(id, 256);

function rangeText(range: ActivityEntry['range']) {
  if (!range) return undefined;
  return (range.start === range.end ? String(range.start) : range.start + '–' + range.end) + ' tick';
}

export function beginActivity(session: ProjectSession, request: Request, context: AgentRequestContext): ActivityEntry {
  const params = record(request.params);
  const command = request.method === 'transact' || request.method === 'subscribe'
    ? request.method : string(params.cmd) || request.method;
  const title = activityText(
    request.method === 'transact' ? string(params.label) || '批量编辑' : titleOf(command),
    200,
  );
  const args = record(params.args);
  const { named, ...target } = describeTargets(session.project, args);
  const range = requestRange(session.project, args);
  const calls = Array.isArray(params.commands) ? params.commands : [];
  const steps = request.method === 'transact' ? calls.slice(0, 64).map((input, index) => {
    const call = record(input);
    const command = activityText(string(call.cmd) ?? '未知命令', 160);
    const target = describeTargets(session.project, record(call.args));
    return { command, title: titleOf(command), summary: target.named.join(' · ') || '第 ' + (index + 1) + ' 步' };
  }) : undefined;
  return {
    id: context.ticket,
    sessionId: session.sessionId,
    clientId: context.clientId,
    requestId: typeof request.id === 'string' ? activityText(request.id, 160) : request.id,
    startedAt: context.startedAt,
    command: activityText(command, 160),
    title,
    summary: [...named, rangeText(range), steps?.length ? steps.length + ' 步' : undefined].filter(Boolean).join(' · ') || title,
    category: categoryOf(request.method, command),
    status: 'running',
    revision: session.revision,
    ...target,
    range,
    steps,
    args: activityPayload(steps ? { commands: calls, dryRun: params.dryRun === true } : params.args),
  };
}

const fieldNames: Record<string, string> = {
  name: '名称', author: '作者', description: '描述', tracks: '轨道', patterns: '片段源', regions: '片段',
  audioClips: '音频片段', markers: '标记', sections: '区段', instruments: '乐器', assets: '素材',
  drumPresets: '鼓组预设', tempos: '速度', timeSignatures: '拍号', cycle: '循环', audio: '声音设置',
  volume: '音量', pan: '声像', muted: '静音', solo: '独奏', locked: '锁定', start: '起点', end: '终点',
  length: '长度', loop: '循环', offset: '偏移', durationSeconds: '时长（秒）', offsetSeconds: '偏移（秒）',
  instrumentId: '乐器', color: '颜色', enabled: '启用', masterGain: '主音量', mode: '模式',
  previewBackend: '监听音源', monitor: '监听', profileId: '声音配置', delay: 'Delay', drumPresetId: '鼓组预设',
  trackId: '轨道', patternId: '片段源', backend: '音源', kind: '类型', midiEvents: 'MIDI 事件',
  analysis: '音频分析', bpm: 'BPM', numerator: '分子', denominator: '分母', tick: '位置',
};
const fieldName = (key: string): string => Object.hasOwn(fieldNames, key) ? fieldNames[key] : key;

function fieldValue(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'string') return activityText(value, 160);
  if (Array.isArray(value)) return value.length + ' 项';
  return activityText(JSON.stringify(activityPayload(value, 16, 5)), 160);
}

const noteSnapshot = ({ id, tick, duration, midi, velocity, pan, detune, height, instrumentId, sourceProgram, midiSource }: Note): Note => ({
  id, tick, duration, midi, velocity, pan, detune, height, instrumentId, sourceProgram,
  ...(midiSource ? { midiSource: {
    onOrder: midiSource.onOrder, offOrder: midiSource.offOrder, releaseVelocity: midiSource.releaseVelocity,
    offSourceTrack: midiSource.offSourceTrack,
  } } : {}),
});

const regionSnapshot = ({ id, trackId, patternId, start, length, offset, loop, name, color, midiEndExclusive }: Region): Region => ({
  id, trackId, patternId, start, length, offset, loop, name: name && activityText(name), color: color && activityText(color, 100), midiEndExclusive,
});

function compareByKey<T, K>(
  before: readonly T[] | undefined,
  after: readonly T[] | undefined,
  key: (value: T) => K,
  compare: (previous?: T, next?: T) => void,
) {
  if (before === after) return;
  if (!before?.length) {
    for (const item of after ?? []) compare(undefined, item);
    return;
  }
  if (!after?.length) {
    for (const item of before) compare(item, undefined);
    return;
  }
  let start = 0, oldEnd = before.length, newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (oldEnd === newEnd) {
    let index = start;
    while (index < oldEnd && (before[index] === after[index] || key(before[index]) === key(after[index]))) index++;
    if (index === oldEnd) {
      for (let i = start; i < oldEnd; i++) if (before[i] !== after[i]) compare(before[i], after[i]);
      return;
    }
  }
  const index = new Map<K, T>();
  for (let i = start; i < oldEnd; i++) index.set(key(before[i]), before[i]);
  for (let i = start; i < newEnd; i++) {
    const next = after[i];
    const id = key(next), previous = index.get(id);
    index.delete(id);
    if (previous !== next) compare(previous, next);
  }
  for (const item of index.values()) compare(item, undefined);
}

const idOf = (item: { id: string }) => item.id;

function projectDiff(before: Project, after: Project, current: ActivityEntry, selectedRegionId?: string) {
  const changes: NoteChange[] = [];
  const regions: NonNullable<ActivityEntry['regions']> = [];
  const details: NonNullable<ActivityEntry['details']> = [];
  const counts = { added: 0, removed: 0, edited: 0 };
  const trackIds = new Set<string>(), regionIds = new Set<string>(), patternIds = new Set<string>();
  const priorOwners = new Map<string, Region | null>();
  const laterOwners = new Map<string, Region | null>();
  let detailChanges = 0, totalRegions = 0;
  function indexOwners(project: Project, index: Map<string, Region | null>) {
    for (const r of project.regions) {
      const owner = index.get(r.patternId);
      if (!index.has(r.patternId) || r.id === selectedRegionId) index.set(r.patternId, r);
      else if (owner?.id !== selectedRegionId) index.set(r.patternId, null);
    }
  }
  if (before.patterns !== after.patterns) {
    indexOwners(before, priorOwners);
    indexOwners(after, laterOwners);
  }

  function add(label: string, a: unknown, b: unknown) {
    detailChanges++;
    if (details.length < MAX_DETAILS) details.push({ label: activityText(label, 200), before: fieldValue(a), after: fieldValue(b) });
  }

  function diffFields(label: string, a: unknown, b: unknown, skipped: string[] = [], depth = 0) {
    if (a === b) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length || !a.every((item, i) => item === b[i])) {
        // Equal-length event changes keep a compact sample, instead of two identical counts.
        const printed = (rows: unknown[]) => rows.length + ' 项 ' + (rows.length ? JSON.stringify(activityPayload(rows, 12, 3)) : '');
        add(label, printed(a), printed(b));
      }
    } else if (a != null && b != null && typeof a === 'object' && typeof b === 'object' && depth < 3) {
      const prior = record(a), next = record(b);
      for (const key of new Set([...Object.keys(prior), ...Object.keys(next)]))
        if (!skipped.includes(key)) diffFields(label + ' · ' + fieldName(key), prior[key], next[key], [], depth + 1);
    } else add(label, a, b);
  }

  compareByKey(before.patterns, after.patterns, idOf, (a, b) => {
    const pattern = b ?? a!;
    patternIds.add(pattern.id);
    const owner = laterOwners.get(pattern.id) ?? priorOwners.get(pattern.id);
    if (owner) trackIds.add(owner.trackId);
    const label = nameOf('片段源', pattern.name);
    if (!a || !b) add(label, a?.name, b?.name);
    else diffFields(label, a, b, ['notes']);
    compareByKey(a?.notes, b?.notes, idOf, (prior, next) => {
      if (prior && next && notePropertiesEqual(prior, next)) return;
      counts[prior ? next ? 'edited' : 'removed' : 'added']++;
      if (changes.length < MAX_CHANGES) changes.push({
        patternId: pattern.id,
        trackId: owner?.trackId,
        regionId: owner?.id,
        before: prior && noteSnapshot(prior),
        after: next && noteSnapshot(next),
      });
    });
  });

  let priorPatternNames: Map<string, string> | undefined, nextPatternNames: Map<string, string> | undefined;
  compareByKey(before.regions, after.regions, idOf, (a, b) => {
    const region = b ?? a!;
    const names = b
      ? (nextPatternNames ??= new Map(after.patterns.map((p) => [p.id, p.name])))
      : (priorPatternNames ??= new Map(before.patterns.map((p) => [p.id, p.name])));
    const label = nameOf('片段', region.name ?? names.get(region.patternId));
    const priorChanges = detailChanges;
    if (!a || !b) add(label, a && rangeText({ start: a.start, end: a.start + a.length }), b && rangeText({ start: b.start, end: b.start + b.length }));
    else diffFields(label, a, b);
    if (priorChanges === detailChanges) return;
    regionIds.add(region.id);
    if (a) { trackIds.add(a.trackId); patternIds.add(a.patternId); }
    if (b) { trackIds.add(b.trackId); patternIds.add(b.patternId); }
    totalRegions++;
    if (regions.length < MAX_CHANGES) regions.push({ before: a && regionSnapshot(a), after: b && regionSnapshot(b) });
  });

  const collections = ['tracks', 'audioClips', 'markers', 'sections', 'instruments', 'assets', 'drumPresets'] as const;
  for (const key of collections) {
    compareByKey(before[key] as Entity[] | undefined, after[key] as Entity[] | undefined, idOf, (a, b) => {
      const item = b ?? a!;
      if (key === 'tracks') trackIds.add(item.id);
      if (key === 'audioClips') {
        if (a?.trackId) trackIds.add(a.trackId);
        if (b?.trackId) trackIds.add(b.trackId);
      }
      const label = nameOf(fieldName(key), item.name);
      if (!a || !b) add(label, a?.name ?? a?.id, b?.name ?? b?.id);
      else diffFields(label, a, b, key === 'assets' ? ['data'] : []);
    });
  }
  if (before.tracks !== after.tracks && before.tracks.length === after.tracks.length && before.tracks.some((t, i) => t.id !== after.tracks[i].id)) {
    const priorPositions = new Map(before.tracks.map((track, index) => [track.id, index]));
    after.tracks.forEach((track, index) => {
      const prior = priorPositions.get(track.id);
      if (prior !== undefined && prior !== index) add(nameOf('轨道', track.name) + ' · 顺序', prior + 1, index + 1);
    });
  }

  for (const key of ['tempos', 'timeSignatures'] as const) {
    // A map can contain legacy events at a shared tick. Compare the stored list then.
    const a = before[key], b = after[key];
    if (a === b) continue;
    if (new Set(a.map((e) => e.tick)).size !== a.length || new Set(b.map((e) => e.tick)).size !== b.length) {
      diffFields(fieldName(key), a, b);
      continue;
    }
    compareByKey<Tempo | TimeSignature, number>(a, b, (item) => item.tick, (previous, next) => {
      const label = fieldName(key) + ' · ' + (next ?? previous!).tick + ' tick';
      if (!previous || !next) add(label, previous, next);
      else diffFields(label, previous, next);
    });
  }
  const accounted = new Set<string>([...collections, 'patterns', 'regions', 'tempos', 'timeSignatures', 'modifiedAt']);
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Project>)
    if (!accounted.has(key)) diffFields(fieldName(key), before[key], after[key]);

  const keptNotes = counts.added + counts.removed + counts.edited;
  const warnings: string[] = [];
  if (keptNotes > changes.length) warnings.push('显示前 ' + changes.length + ' 个音符的变更，共 ' + keptNotes + ' 个');
  if (totalRegions > regions.length) warnings.push('显示前 ' + regions.length + ' 个片段的变更，共 ' + totalRegions + ' 个');
  if (detailChanges > details.length) warnings.push('另有 ' + (detailChanges - details.length) + ' 个字段变更');
  const patternId = current.patternId ?? only(patternIds);
  const owner = patternId ? laterOwners.get(patternId) ?? priorOwners.get(patternId) : undefined;
  return {
    hasChanges: keptNotes > 0 || detailChanges > 0,
    changes: changes.length ? changes : undefined,
    regions: regions.length ? regions : undefined,
    details: details.length ? details : undefined,
    counts: keptNotes ? counts : undefined,
    patternId,
    trackId: current.trackId ?? only(trackIds) ?? owner?.trackId,
    regionId: current.regionId ?? only(regionIds) ?? owner?.id,
    warnings,
    totalRegions,
  };
}

interface Entity { id: string; name?: string; trackId?: string }

export interface ActivityFinish {
  before: Project;
  after: Project;
  endRevision: number;
  selectionRegionId?: string;
  dryRun?: boolean;
  trace?: BatchTrace;
  finishedAt?: number;
}

export function finishActivity(entry: ActivityEntry, reply: Reply, finish: ActivityFinish): ActivityEntry {
  const { before, after, endRevision, selectionRegionId, dryRun, trace, finishedAt = Date.now() } = finish;
  const elapsedMs = Math.max(0, finishedAt - entry.startedAt);
  const result = reply.result ?? {};
  const warnings = (Array.isArray(result.warnings) ? result.warnings : []).slice(0, 32)
    .filter((x): x is string => typeof x === 'string').map((x) => activityText(x));
  const isBatchFailure = reply.error && trace && !('project' in trace);
  const steps = entry.steps?.map((step, index) => {
    const commandResult = trace?.results[index];
    const outcomes = [
      commandResult?.created?.length ? '新增 ' + commandResult.created.length : undefined,
      commandResult?.removed?.length ? '删除 ' + commandResult.removed.length : undefined,
      commandResult?.affected?.length ? '涉及 ' + commandResult.affected.length : undefined,
    ].filter(Boolean).join(' · ');
    return { ...step, summary: outcomes ? step.summary + ' · ' + outcomes : step.summary, failed: isBatchFailure ? index + 1 === trace.failedStep : undefined };
  });
  const completed: ActivityEntry = { ...entry, elapsedMs, endRevision, steps, warnings, status: 'success' };
  if (reply.error) {
    const code = reply.error.data.code;
    const message = activityText(reply.error.message, 500);
    const rollback = entry.command === 'transact' && isBatchFailure && trace.results.length > 0;
    return {
      ...completed,
      status: rollback ? 'rollback' : 'failed',
      summary: isBatchFailure && trace.failedStep ? '第 ' + trace.failedStep + ' 步：' + message : message,
      error: { code, message },
    };
  }

  completed.result = activityPayload(result);
  const data = record(result.data);
  const output = record(Array.isArray(result.results) ? result.results[0] : undefined);
  const responseRange = record(data.range ?? output.range);
  const start = number(responseRange.start), end = number(responseRange.end), tick = number(output.tick);
  if (start !== undefined && end !== undefined) completed.range = { start, end };
  else if (tick !== undefined) completed.range = { start: tick, end: tick };

  if (entry.command === 'query.gameTicks' && Array.isArray(data.items) && typeof data.targetTps === 'number') {
    const tempo = createTempoMap(before), targetTps = data.targetTps;
    const rows = data.items as Omit<NonNullable<ActivityEntry['game']>['points'][number], 'errorMs'>[];
    completed.game = {
      targetTps,
      points: rows.slice(0, MAX_GAME_POINTS).map((point) => ({
        ...point,
        errorMs: (point.gameTick / targetTps - tempo.seconds(point.absoluteTick)) * 1000,
      })),
      collisionGameTicks: number(data.collisionGameTicks) ?? 0,
      sharedGameTicks: number(data.sharedGameTicks) ?? 0,
    };
    if (rows.length > MAX_GAME_POINTS) warnings.push('显示本页前 ' + MAX_GAME_POINTS + ' 个游戏刻落点');
    completed.summary += ' · ' + targetTps + ' TPS · ' + completed.game.collisionGameTicks + ' 处起音碰撞';
  }
  const total = number(data.total) ?? number(data.regionCount);
  if (total !== undefined) completed.summary += ' · ' + total + ' 项';
  else if (Array.isArray(result.data)) completed.summary += ' · ' + result.data.length + ' 项';
  else if (entry.command === 'query.track' && number(record(data.notes).total) !== undefined)
    completed.summary += ' · ' + record(data.notes).total + ' 个音符';

  const path = string(output.path);
  if (path) completed.summary += ' · ' + activityText(path.split(/[/\\]/).at(-1) ?? path, 150);
  if (Array.isArray(output.stems)) completed.summary += ' · ' + output.stems.length + ' 个分轨文件';
  if (output.label && (entry.command === 'history.undo' || entry.command === 'history.redo'))
    completed.summary += ' · ' + activityText(String(output.label), 150);

  const snapshot = trace && 'project' in trace ? trace.project : after;
  if ((trace || entry.command === 'history.undo' || entry.command === 'history.redo') && before !== snapshot) {
    const { hasChanges, totalRegions, warnings: diffWarnings, ...diff } = projectDiff(before, snapshot, entry, selectionRegionId);
    const descriptions = [diff.counts?.added ? '新增 ' + diff.counts.added : undefined,
      diff.counts?.removed ? '删除 ' + diff.counts.removed : undefined,
      diff.counts?.edited ? '修改 ' + diff.counts.edited : undefined].filter(Boolean);
    const offsets = diff.regions?.flatMap(({ before, after }) => [before, after].filter((r): r is Region => r !== undefined));
    if (!completed.range && offsets?.length) completed.range = {
      start: Math.min(...offsets.map((r) => r.start)),
      end: Math.max(...offsets.map((r) => r.start + r.length)),
    };
    const inferred = !entry.regionId && !entry.trackId && !entry.patternId && describeTargets(snapshot, diff).named;
    const status = dryRun ? 'preview' : hasChanges ? 'success' : 'unchanged';
    return {
      ...completed,
      ...diff,
      status,
      summary: [completed.summary, inferred && inferred.join(' · '), descriptions.length && descriptions.join(' · ') + ' 个音符',
        totalRegions && totalRegions + ' 个片段变更', !hasChanges && '工程未变更'].filter(Boolean).join(' · '),
      warnings: [...warnings, ...diffWarnings],
    };
  }
  if (dryRun || trace) {
    completed.status = dryRun ? 'preview' : 'unchanged';
    completed.summary += ' · 工程未变更';
  }
  return completed;
}
