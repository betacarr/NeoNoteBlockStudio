import {
  ArrowClockwise, ArrowLeft, ArrowRight, CaretDown, CaretUp, Check, Clock, Code, Copy, Crosshair,
  DownloadSimple, File, Funnel, GearSix, ListBullets, MagnifyingGlass, Minus, MusicNote,
  PencilSimple, Play, Plugs, Pulse, SidebarSimple, PictureInPicture, Rows, Trash, Warning, X,
} from '@phosphor-icons/react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ActivityEntry, ActivityMode, ActivitySettings, GamePoint } from '../agent/activity-types';
import type { AgentState } from '../agent/protocol';
import { noteName } from '../core/instruments';
import type { Note, Region } from '../core/types';
import type { AgentActivityStore } from './use-agent-activity';
import './AgentActivity.css';

interface Props {
  state: AgentState;
  entries: ActivityEntry[];
  settings: ActivitySettings;
  onSettings: (settings: ActivitySettings) => void;
  paused: boolean;
  onResume: () => void;
  onLocate: (entry: ActivityEntry, point?: GamePoint) => void;
  onClear: () => void;
  onRevoke: () => void;
  onDisconnect: () => void;
}

const categories = {
  edit: { label: '编辑', icon: PencilSimple },
  query: { label: '查询', icon: MagnifyingGlass },
  playback: { label: '播放', icon: Play },
  file: { label: '文件', icon: File },
  connection: { label: '连接', icon: Plugs },
};
const topics = {
  all: { label: '全部主题', matches: () => true },
  errors: { label: '错误与回滚', matches: (entry: ActivityEntry) => !!entry.error || entry.status === 'failed' || entry.status === 'rollback' },
  game: { label: '游戏刻', matches: (entry: ActivityEntry) => !!entry.game || entry.command.toLowerCase().includes('gametick') },
  notes: { label: '音符', matches: (entry: ActivityEntry) => !!entry.changes?.length || commandsMatch(entry, ['note.']) },
  tracks: { label: '轨道与混音', matches: (entry: ActivityEntry) => commandsMatch(entry, ['track.', 'mixer.', 'instrument.', 'delay.']) },
  timeline: { label: '时间线与历史', matches: (entry: ActivityEntry) => commandsMatch(entry, ['tempo.', 'meter.', 'timing.', 'region.', 'marker.', 'section.', 'history.']) },
};
const statuses = {
  running: { label: '进行中', icon: Pulse },
  success: { label: '已完成', icon: Check },
  failed: { label: '失败', icon: Warning },
  preview: { label: '预览', icon: MagnifyingGlass },
  rollback: { label: '已撤销', icon: ArrowClockwise },
  unchanged: { label: '无变更', icon: Minus },
};
const modes: { id: ActivityMode; label: string; title: string }[] = [
  { id: 'silent', label: '静默', title: '保留活动记录，隐藏自动反馈' },
  { id: 'standard', label: '标准', title: '显示编辑反馈' },
  { id: 'follow', label: '跟随', title: '显示编辑反馈，并跟随 Agent 编辑位置' },
];
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const ROW_HEIGHT = 46;
const DEFAULT_HEIGHT = 280;
const MIN_HEIGHT = 226;
const PAGE_SIZE = 20;

function displayDuration(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} 秒`;
}

function commandsMatch(entry: ActivityEntry, prefixes: string[]) {
  return [entry.command, ...(entry.steps?.map((step) => step.command) ?? [])].some((command) =>
    prefixes.some((prefix) => command.startsWith(prefix) || command.startsWith(`query.${prefix.slice(0, -1)}`)));
}

function Status({ status }: { status: ActivityEntry['status'] }) {
  const { label, icon: Icon } = statuses[status];
  return <span className="agent-activity-tag" data-status={status}><Icon size={11} aria-hidden="true" />{label}</span>;
}

function json(value: unknown) {
  return JSON.stringify(value, null, 2) ?? '—';
}

function activitySearch(entry: ActivityEntry) {
  return [
    entry.title, entry.summary, entry.command, entry.error?.message, entry.error?.code,
    entry.trackId, entry.regionId, entry.patternId, entry.clientId, entry.requestId,
    categories[entry.category].label, statuses[entry.status].label, ...(entry.warnings ?? []),
    ...(entry.details?.flatMap(({ label, before, after }) => [label, before, after]) ?? []),
    ...(entry.steps?.flatMap(({ title, command, summary }) => [title, command, summary]) ?? []),
  ].join(' ').toLocaleLowerCase();
}

function useCapsuleActivity(latest: ActivityEntry | undefined, enabled: boolean) {
  const [active, setActive] = useState<Pick<ActivityEntry, 'id' | 'status'> | null>(null);
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const id = latest?.id;
  const status = latest?.status;
  useEffect(() => {
    setActive(null);
    const entry = latestRef.current;
    if (!entry || !enabled) return;
    const { startedAt, elapsedMs = 0 } = entry;
    if (status === 'running') {
      const delay = Math.max(0, 150 - (Date.now() - startedAt));
      const timer = setTimeout(() => setActive({ id: entry.id, status }), delay);
      return () => clearTimeout(timer);
    }
    if (status && status !== 'unchanged') {
      const remaining = (status === 'failed' || status === 'rollback' ? 5200 : 3200) - (Date.now() - startedAt - elapsedMs);
      if (remaining <= 0) return;
      setActive({ id: entry.id, status });
      const timer = setTimeout(() => setActive(null), remaining);
      return () => clearTimeout(timer);
    }
  }, [id, status, enabled]);
  return active && active.id === id && active.status === status ? latest : undefined;
}

function maxPanelHeight() {
  return Math.max(MIN_HEIGHT, Math.floor(window.innerHeight * 0.55));
}

function ActivityRows({
  entries, selected, filterKey, onSelect,
}: {
  entries: ActivityEntry[];
  selected?: string;
  filterKey: string;
  onSelect: (entry: ActivityEntry) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const previous = useRef<{ key: string; first?: string }>({ key: filterKey });
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(160);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    setHeight(node.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeight(node.clientHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = scroll.current;
    const { key, first } = previous.current;
    previous.current = { key: filterKey, first: entries[0]?.id };
    if (!node) return;
    if (key !== filterKey) node.scrollTop = 0;
    else if (first && node.scrollTop > 0 && first !== entries[0]?.id) {
      const inserted = entries.findIndex((entry) => entry.id === first);
      if (inserted > 0) node.scrollTop += inserted * ROW_HEIGHT;
    }
    setTop(node.scrollTop);
  }, [entries, filterKey]);

  const start = Math.min(Math.max(0, Math.floor(top / ROW_HEIGHT) - 4), entries.length);
  const end = Math.min(entries.length, Math.ceil((top + height) / ROW_HEIGHT) + 4);
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const node = scroll.current;
    if (!node) return;
    let next = index;
    switch (event.key) {
      case 'ArrowUp': next--; break;
      case 'ArrowDown': next++; break;
      case 'Home': next = 0; break;
      case 'End': next = entries.length - 1; break;
      default: return;
    }
    event.preventDefault();
    next = Math.max(0, Math.min(entries.length - 1, next));
    if (next * ROW_HEIGHT < node.scrollTop) node.scrollTop = next * ROW_HEIGHT;
    else if ((next + 1) * ROW_HEIGHT > node.scrollTop + node.clientHeight)
      node.scrollTop = (next + 1) * ROW_HEIGHT - node.clientHeight;
    setTop(node.scrollTop);
    requestAnimationFrame(() => node.querySelector<HTMLButtonElement>(`[data-index="${next}"]`)?.focus({ preventScroll: true }));
  }
  return (
    <div
      className="agent-activity-list"
      ref={scroll}
      onScroll={(event) => setTop(event.currentTarget.scrollTop)}
      aria-label="活动列表"
    >
      {entries.length ? (
        <div role="list" className="agent-activity-rows" style={{ height: entries.length * ROW_HEIGHT }}>
          {entries.slice(start, end).map((entry, offset) => {
            const index = start + offset;
            const { label, icon: Icon } = categories[entry.category];
            return (
              <div
                key={entry.id}
                className="agent-activity-row"
                role="listitem"
                aria-posinset={index + 1}
                aria-setsize={entries.length}
                style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
              >
                <button
                  type="button"
                  className="agent-activity-record"
                  data-index={index}
                  data-category={entry.category}
                  data-status={entry.status}
                  aria-pressed={selected === entry.id}
                  onClick={() => onSelect(entry)}
                  onKeyDown={(event) => move(event, index)}
                  title={`${entry.title} · ${entry.summary}`}
                >
                  <span className="agent-activity-record-icon" title={label}><Icon size={15} aria-label={label} /></span>
                  <span className="agent-activity-record-info">
                    <strong>{entry.title}{(entry.repeat ?? 0) > 1 && <small className="agent-activity-repeat">×{entry.repeat}</small>}</strong>
                    <small className="agent-activity-record-summary">{entry.summary}</small>
                  </span>
                  <span className="agent-activity-record-meta">
                    <span className="agent-activity-row-status">{statuses[entry.status].label}</span>
                    <time dateTime={new Date(entry.startedAt).toISOString()}>{timeFormat.format(entry.startedAt)}</time>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="agent-activity-empty">
          <ListBullets size={24} weight="light" aria-hidden="true" />
          <strong>{filterKey === 'all:all:' ? '还没有活动记录' : '没有匹配的活动'}</strong>
        </div>
      )}
    </div>
  );
}

function PageControls({ page, total, setPage }: { page: number; total: number; setPage: (page: number) => void }) {
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) return null;
  return (
    <div className="agent-activity-pager">
      <span>{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} / {total}</span>
      <button type="button" aria-label="上一页" title="上一页" disabled={page === 0} onClick={() => setPage(page - 1)}><ArrowLeft size={14} /></button>
      <button type="button" aria-label="下一页" title="下一页" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><ArrowRight size={14} /></button>
    </div>
  );
}

function DiffTable({
  rows, label,
}: {
  rows: { label: string; before?: string; after?: string }[];
  label: string;
}) {
  const [requested, setPage] = useState(0);
  const page = Math.min(requested, Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1));
  return (
    <section className="agent-activity-section" aria-label={label}>
      <h4>{label}</h4>
      <table>
        <thead><tr><th scope="col">项目</th><th scope="col">修改前</th><th scope="col">修改后</th></tr></thead>
        <tbody>
          {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((row, index) => (
            <tr key={index}><th scope="row">{row.label}</th><td>{row.before ?? '—'}</td><td>{row.after ?? '—'}</td></tr>
          ))}
        </tbody>
      </table>
      <PageControls page={page} total={rows.length} setPage={setPage} />
    </section>
  );
}

function noteDiff(note?: Note, other?: Note) {
  if (!note) return;
  const pitch = noteName(note.midi);
  const base = `${pitch} · ${note.tick} tick`;
  const fields = [
    ['时值', 'duration', `${note.duration} tick`],
    ['力度', 'velocity', `${Math.round(note.velocity * 100)}%`],
    ['声像', 'pan', `${Math.round(note.pan * 100)}%`],
    ['微调', 'detune', `${note.detune} 音分`],
    ['高度', 'height', String(note.height)],
    ['音色', 'instrumentId', note.instrumentId ?? '跟随轨道'],
  ] as const;
  return [base, ...fields.filter(([, key]) => !other || note[key] !== other[key]).map(([label, , value]) => `${label} ${value}`)].join(' · ');
}

function regionDiff(region?: Region) {
  if (!region) return;
  return [
    region.name,
    `${region.start}–${region.start + region.length} tick`,
    region.offset ? `偏移 ${region.offset} tick` : '',
    region.loop ? '循环' : '',
  ].filter(Boolean).join(' · ');
}

function GameTicks({ game, selected, onLocate }: {
  game: NonNullable<ActivityEntry['game']>;
  selected?: GamePoint;
  onLocate: (point: GamePoint) => void;
}) {
  const [page, setPage] = useState(() => Math.floor(Math.max(0, selected ? game.points.indexOf(selected) : 0) / PAGE_SIZE));
  const [onlyCollisions, setOnlyCollisions] = useState(false);
  const active = useRef<HTMLTableRowElement>(null);
  const points = useMemo(() => onlyCollisions ? game.points.filter((point) => point.distinctOnsetsAtGameTick > 1) : game.points, [game.points, onlyCollisions]);
  const visiblePage = Math.min(page, Math.max(0, Math.ceil(points.length / PAGE_SIZE) - 1));
  useLayoutEffect(() => {
    if (!selected) return;
    const frame = requestAnimationFrame(() => active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [selected]);
  return (
    <section className="agent-activity-section agent-activity-game" aria-label="游戏刻明细">
      <div className="agent-activity-section-top">
        <h4>游戏刻 · {game.targetTps} TPS</h4>
        <label><input type="checkbox" checked={onlyCollisions} onChange={(event) => { setOnlyCollisions(event.target.checked); setPage(0); }} /> 仅看碰撞</label>
      </div>
      <p>{game.collisionGameTicks} 个碰撞刻 · {game.sharedGameTicks} 个同刻 · {game.points.length} 个音符</p>
      {points.length ? (
        <table>
          <thead><tr><th scope="col">游戏刻</th><th scope="col">音符</th><th scope="col">偏差</th><th scope="col">同刻</th><th scope="col">定位</th></tr></thead>
          <tbody>
            {points.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE).map((point, index) => {
              const collision = point.distinctOnsetsAtGameTick > 1;
              return (
                <tr key={`${point.regionId}:${point.id}:${index}`} ref={selected === point ? active : undefined} data-collision={collision} data-selected={selected === point}>
                  <td>{point.gameTick}</td><td>{noteName(point.midi)}</td><td>{point.errorMs > 0 ? '+' : ''}{point.errorMs.toFixed(2)} ms</td>
                  <td title={collision ? `${point.distinctOnsetsAtGameTick} 个起音位置量化到相同游戏刻` : undefined}>{point.notesAtGameTick}{collision && <Warning size={12} aria-label="碰撞" />}</td>
                  <td><button type="button" title={`定位工程 tick ${point.absoluteTick}`} aria-label={`定位游戏刻 ${point.gameTick} · ${noteName(point.midi)}`} onClick={() => onLocate(point)}><Crosshair size={14} /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p>没有匹配的游戏刻。</p>}
      <PageControls page={visiblePage} total={points.length} setPage={setPage} />
    </section>
  );
}

function EntryInspector({
  entry, onLocate, onCopy, onClose,
}: {
  entry: ActivityEntry;
  onLocate: (entry: ActivityEntry, point?: GamePoint) => void;
  onCopy: (value: unknown) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<'overview' | 'diff' | 'game' | 'technical'>('overview');
  const [gamePoint, setGamePoint] = useState<GamePoint>();
  const contentRef = useRef<HTMLDivElement>(null);
  const hasDiff = !!(entry.details?.length || entry.changes?.length || entry.regions?.length);
  const canLocate = !!(entry.regionId || entry.trackId || entry.range || entry.patternId ||
    entry.changes?.some((change) => change.regionId || change.trackId) || entry.regions?.length || entry.game?.points.length);
  const diffRows = useMemo(() => view !== 'diff' ? undefined : {
    notes: entry.changes?.map(({ before, after }) => ({
      label: before && after ? '编辑音符' : after ? '新增音符' : '移除音符',
      before: noteDiff(before, after), after: noteDiff(after, before),
    })),
    regions: entry.regions?.map(({ before, after }) => ({
      label: before && after ? '编辑片段' : after ? '新增片段' : '移除片段',
      before: regionDiff(before), after: regionDiff(after),
    })),
  }, [entry.changes, entry.regions, view]);
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [view]);
  function locateGamePoint(point: GamePoint) {
    setGamePoint(point);
    onLocate(entry, point);
  }
  function openGameTicks() {
    setView('game');
    if (!entry.game || view === 'game') return;
    const first = gamePoint ?? entry.game.points.find((point) => point.distinctOnsetsAtGameTick > 1) ?? entry.game.points[0];
    if (first) locateGamePoint(first);
  }
  return (
    <aside className="agent-activity-inspector" aria-label="活动详情">
      <div className="agent-activity-inspector-head">
        <div className="agent-activity-inspector-title">
          <h3 title={entry.title}>{entry.title}</h3>
          <Status status={entry.status} />
          {canLocate && (
            <button type="button" className="agent-activity-locate" aria-label="定位修改区域" onClick={() => onLocate(entry)}>
              <Crosshair size={14} aria-hidden="true" />定位
            </button>
          )}
          <button type="button" aria-label="收起活动详情" title="收起活动详情" onClick={onClose}><X size={14} /></button>
        </div>
        <div className="agent-activity-inspector-tabs" role="group" aria-label="详情视图">
          <button type="button" aria-pressed={view === 'overview'} onClick={() => setView('overview')}>概览</button>
          {hasDiff && <button type="button" aria-label="查看修改前后" aria-pressed={view === 'diff'} onClick={() => setView('diff')}>修改前后</button>}
          {entry.game && (
            <button type="button" aria-label="查看游戏刻" aria-pressed={view === 'game'} onClick={openGameTicks}>
              <MusicNote size={13} aria-hidden="true" />游戏刻{entry.game.collisionGameTicks > 0 && <span className="agent-activity-collision-count">{entry.game.collisionGameTicks}</span>}
            </button>
          )}
          <button type="button" aria-label="查看技术 JSON" aria-pressed={view === 'technical'} onClick={() => setView('technical')}><Code size={14} aria-hidden="true" />JSON</button>
        </div>
      </div>
      <div className="agent-activity-inspector-content" ref={contentRef}>
        {view === 'overview' && (
          <>
            <p className="agent-activity-summary">{entry.summary}</p>
            {!!entry.counts && (
              <div className="agent-activity-change-counts">
                <span>新增 <strong>{entry.counts.added}</strong></span>
                <span>移除 <strong>{entry.counts.removed}</strong></span>
                <span>编辑 <strong>{entry.counts.edited}</strong></span>
              </div>
            )}
            {entry.error && <div className="agent-activity-notice" data-level="error"><Warning size={15} /><div><strong>{entry.error.code}</strong><p>{entry.error.message}</p></div></div>}
            {!!entry.warnings?.length && <div className="agent-activity-notice"><Warning size={15} /><ul>{entry.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
            <dl className="agent-activity-facts">
              <dt>开始时间</dt><dd>{dateFormat.format(entry.startedAt)}</dd>
              {entry.elapsedMs !== undefined && <><dt>用时</dt><dd>{displayDuration(entry.elapsedMs)}</dd></>}
              <dt>版本</dt><dd>{entry.revision}{entry.endRevision !== undefined && entry.endRevision !== entry.revision && ` → ${entry.endRevision}`}</dd>
              {entry.range && <><dt>范围</dt><dd>{entry.range.start}–{entry.range.end} tick</dd></>}
              {entry.clientId && <><dt>客户端</dt><dd>{entry.clientId}</dd></>}
              {entry.trackId && <><dt>轨道</dt><dd>{entry.trackId}</dd></>}
              {entry.regionId && <><dt>片段</dt><dd>{entry.regionId}</dd></>}
            </dl>
            {!!entry.steps?.length && (
              <section className="agent-activity-section" aria-label="执行步骤">
                <h4>执行步骤 · {entry.steps.length}</h4>
                <ol className="agent-activity-steps">
                  {entry.steps.map((step, index) => (
                    <li key={index} data-failed={step.failed}>
                      <span>{index + 1}</span>
                      <div><strong>{step.title}</strong><p>{step.summary}</p></div>
                      {step.failed && <Warning size={14} aria-label="失败" />}
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {!!entry.details?.length && !entry.changes?.length && !entry.regions?.length &&
              <DiffTable label="变更明细" rows={entry.details} />}
          </>
        )}
        {view === 'diff' && (
          <>
            {!!entry.details?.length && <DiffTable label="属性" rows={entry.details} />}
            {!!diffRows?.notes?.length && <DiffTable label={`音符 · ${diffRows.notes.length}`} rows={diffRows.notes} />}
            {!!diffRows?.regions?.length && <DiffTable label={`片段 · ${diffRows.regions.length}`} rows={diffRows.regions} />}
          </>
        )}
        {view === 'game' && entry.game && <GameTicks game={entry.game} selected={gamePoint} onLocate={locateGamePoint} />}
        {view === 'technical' && (
          <section className="agent-activity-section">
            <div className="agent-activity-section-top"><h4>技术数据</h4><button type="button" onClick={() => onCopy(entry)}><Copy size={13} />复制 JSON</button></div>
            <pre>{json(entry)}</pre>
          </section>
        )}
      </div>
    </aside>
  );
}

const layouts = {
  floating: { label: '悬浮窗', icon: PictureInPicture },
  side: { label: '右侧栏', icon: SidebarSimple },
  bottom: { label: '下边栏', icon: Rows },
};
type Layout = keyof typeof layouts;
const layoutKey = 'neonbs.activity.layout';
function initialLayout(): Layout {
  try {
    const value = localStorage.getItem(layoutKey);
    if (value === 'side' || value === 'bottom') return value;
  } catch { /* Session-only layout */ }
  return 'floating';
}

export function AgentActivity({ activity, revision, zoom, state, onRevoke, onDisconnect }: Pick<Props, 'state' | 'onRevoke' | 'onDisconnect'> & {
  activity: AgentActivityStore; revision: number; zoom: number;
}) {
  const { entries, settings, paused, visual } = useSyncExternalStore(activity.subscribe, activity.getSnapshot);
  useEffect(() => activity.observeStatus(state), [activity, state]);
  useEffect(() => {
    if (visual) return activity.animate(visual, zoom);
  }, [activity, visual, revision, zoom]);
  if (!state.enabled && !entries.length) return null;
  return <ActivityPanel state={state} entries={entries} settings={settings} paused={paused}
    onSettings={activity.setSettings} onResume={activity.resume} onLocate={activity.locate} onClear={activity.clear}
    onRevoke={onRevoke} onDisconnect={onDisconnect} />;
}

function ActivityPanel({ state, entries, settings, onSettings, paused, onResume, onLocate, onClear, onRevoke, onDisconnect }: Props) {
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [layout, setLayout] = useState(initialLayout);
  const [choosing, setChoosing] = useState(false);
  const [position, setPosition] = useState<{left:number;top:number}>();
  const [floatHeight, setFloatHeight] = useState(412);
  const moving = useRef<{id:number;dx:number;dy:number} | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const compact = layout !== 'bottom';
  const LayoutIcon = layouts[layout].icon;
  const maxHeight = () => compact ? Math.max(MIN_HEIGHT, innerHeight - 86) : maxPanelHeight();
  const currentHeight = compact ? Math.min(floatHeight, maxHeight()) : height;
  const changeHeight = compact ? setFloatHeight : setHeight;
  function choose(value: Layout) {
    setLayout(value);
    setChoosing(false);
    try { localStorage.setItem(layoutKey, value); } catch { /* Keep the in-memory choice */ }
  }
  function clampPosition(left:number, top:number) {
    const box = panelRef.current!.getBoundingClientRect();
    return { left: Math.max(6,Math.min(left,innerWidth-box.width-6)), top: Math.max(6,Math.min(top,innerHeight-box.height-34)) };
  }
  const [category, setCategory] = useState<ActivityEntry['category'] | 'all'>('all');
  const [topic, setTopic] = useState<keyof typeof topics>('all');
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<string | null>();
  const [options, setOptions] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState('');
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ pointerId: number; y: number; height: number } | null>(null);
  const latest = useCapsuleActivity(entries[0], state.enabled && settings.mode !== 'silent');
  const revoked = state.enabled && !!state.reclaimed;
  const status = state.controlled ? '受控' : revoked ? '已收回控制权' : state.clients > 0 ? '已连接' : state.enabled ? '等待连接' : '未连接';
  const capsuleState = revoked ? 'revoked' : latest?.status ?? (state.clients > 0 || state.controlled ? 'connected' : 'idle');
  const capsuleActivity = revoked ? undefined : latest;
  const query = search.trim().toLocaleLowerCase();
  const filterKey = `${category}:${topic}:${query}`;
  const visible = useMemo(() => {
    if (!open) return [];
    return entries.filter((entry) => (category === 'all' || entry.category === category) &&
      topics[topic].matches(entry) && (!query || activitySearch(entry).includes(query)));
  }, [open, entries, category, topic, query]);
  const inspected = selection === null ? undefined : visible.find((entry) => entry.id === selection) ?? (compact ? undefined : visible[0]);
  useLayoutEffect(() => {
    if (!open || !panelRef.current) return;
    const node = panelRef.current;
    const slot = spacer.current;
    const sync = () => {
      if (layout === 'side' && slot) {
        const rect = slot.getBoundingClientRect();
        node.style.setProperty('--side-top', rect.top + 'px');
        node.style.setProperty('--side-height', rect.height + 'px');
        node.style.setProperty('--side-width', rect.width + 'px');
      } else if (layout === 'floating') {
        setFloatHeight(h => Math.min(h, maxHeight()));
        setPosition(prev => prev ? clampPosition(prev.left,prev.top) : prev);
      }
    };
    sync();
    const observer = new ResizeObserver(sync);
    if (slot) observer.observe(slot);
    window.addEventListener('resize',sync);
    return () => { observer.disconnect(); window.removeEventListener('resize',sync); };
  }, [open, layout, floatHeight]);
  useEffect(() => {
    if (!choosing && !options) return;
    function dismiss(event: globalThis.PointerEvent) {
      if ((event.target as Element)?.closest?.('.agent-activity-options,.agent-layout-picker,.agent-activity-heading button')) return;
      setChoosing(false); setOptions(false); setConfirmClear(false);
    }
    window.addEventListener('pointerdown', dismiss, true);
    return () => window.removeEventListener('pointerdown', dismiss, true);
  }, [choosing, options]);
  useEffect(() => {
    if (!open) return;
    const resize = () => setHeight((current) => Math.min(current, maxPanelHeight()));
    window.addEventListener('resize', resize);
    resize();
    return () => window.removeEventListener('resize', resize);
  }, [open]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2800);
    return () => clearTimeout(timer);
  }, [notice]);

  function close(restoreFocus = false) {
    setOpen(false);
    setChoosing(false);
    setOptions(false);
    setConfirmClear(false);
    if (restoreFocus) opener.current?.focus({ preventScroll: true });
  }
  function onKeys(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (choosing) setChoosing(false);
    else if (confirmClear) setConfirmClear(false);
    else if (options) setOptions(false);
    else if (compact && inspected) setSelection(undefined);
    else close(true);
  }
  function dragStart(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, y: event.clientY, height: currentHeight };
  }
  function dragMove(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const next = Math.min(maxHeight(), Math.max(MIN_HEIGHT, drag.current.height + drag.current.y - event.clientY));
    if (compact && position) {
      const bottom = position.top + currentHeight;
      setPosition({...position,top:Math.max(6,bottom-next)});
      changeHeight(Math.min(next,bottom-6));
    } else changeHeight(next);
  }
  async function copy(value: unknown) {
    try {
      await navigator.clipboard.writeText(json(value));
      setNotice('已复制 JSON');
    } catch {
      setNotice('复制失败');
    }
  }
  async function exportHistory() {
    const name = `agent-activity-${new Date().toISOString().slice(0, 10)}.json`;
    try {
      const contents = json(entries);
      if (window.desktop?.saveFile) {
        const file = await window.desktop.saveFile(name, new TextEncoder().encode(contents));
        if (file) setNotice('已导出活动记录');
        return;
      }
      const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('已开始导出');
    } catch {
      setNotice('导出失败');
    }
  }
  const dockTarget = open && layout !== 'floating' ? opener.current?.closest('.studio') : null;
  const panel = open && (
    <section
      id={id}
      aria-label="Agent 活动面板"
      className="agent-activity-panel"
      ref={panelRef}
      data-layout={layout}
      data-docked={!!dockTarget}
      data-motion={settings.motion}
      style={layout === 'side' ? undefined : {height:currentHeight, ...(layout === 'floating' && position ? {...position, bottom:'auto',right:'auto'} : {})}}
      onKeyDown={onKeys}
    >
      {layout !== 'side' && <div
        className="agent-activity-resize"
        role="separator"
        tabIndex={0}
        aria-label="调整活动面板高度"
        aria-orientation="horizontal"
        aria-valuemin={MIN_HEIGHT}
        aria-valuemax={maxHeight()}
        aria-valuenow={currentHeight}
        onDoubleClick={() => changeHeight(Math.min(compact ? 412 : DEFAULT_HEIGHT, maxHeight()))}
        onPointerDown={dragStart}
        onPointerMove={dragMove}
        onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          changeHeight((value) => Math.min(maxHeight(), Math.max(MIN_HEIGHT, value + (event.key === 'ArrowUp' ? 20 : -20))));
        }}
      ><span /></div>}
      <header className="agent-activity-heading"
        onPointerDown={event => {
          if (layout !== 'floating' || event.button !== 0 || (event.target as Element).closest('button')) return;
          const rect = panelRef.current!.getBoundingClientRect();
          moving.current = {id:event.pointerId,dx:event.clientX-rect.left,dy:event.clientY-rect.top};
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const drag = moving.current;
          if (drag?.id === event.pointerId) setPosition(clampPosition(event.clientX-drag.dx,event.clientY-drag.dy));
        }}
        onLostPointerCapture={() => { moving.current = null; }}
        onDoubleClick={event => { if (!(event.target as Element).closest('button')) setPosition(undefined); }}
      >
        <span className="agent-activity-mark"><Pulse size={17} aria-hidden="true" /></span>
        <h2>Agent 活动记录</h2>
        <span className="agent-activity-link" data-connected={state.clients > 0 || state.controlled} data-revoked={revoked}><span />{status}</span>
        <span className="agent-activity-heading-spacer" />
        <button
          type="button"
          aria-label="活动设置"
          aria-expanded={options}
          title="活动设置"
          onClick={() => { setOptions(!options); setChoosing(false); setConfirmClear(false); }}
        ><GearSix size={16} /></button>
        <button type="button" aria-label="切换日志布局" title="切换日志布局" aria-expanded={choosing}
          onClick={() => { setChoosing(!choosing); setOptions(false); setConfirmClear(false); }}>
          <LayoutIcon size={17} />
        </button>
        {choosing && <div className="agent-layout-picker" role="group" aria-label="日志布局">
          {(Object.keys(layouts) as Layout[]).map(key => {
            const ItemIcon = layouts[key].icon;
            return <button key={key} type="button" aria-pressed={layout === key} onClick={() => choose(key)}>
              <ItemIcon size={16}/>{layouts[key].label}{layout === key && <Check size={13}/>}
            </button>;
          })}
        </div>}
        <button type="button" aria-label="折叠活动面板" title="折叠活动面板" onClick={() => close(true)}><Minus size={17} /></button>
      </header>
      <div className="agent-activity-tools">
        {compact ? <select className="agent-activity-topic" aria-label="活动类别" value={category}
          onChange={event => setCategory(event.target.value as typeof category)}>
          <option value="all">全部</option>
          {(Object.keys(categories) as (keyof typeof categories)[]).map(key => <option key={key} value={key}>{categories[key].label}</option>)}
        </select> : <div className="agent-activity-filters" role="group" aria-label="活动类别">
          <button type="button" aria-pressed={category === 'all'} onClick={() => setCategory('all')}><Funnel size={12} aria-hidden="true" />全部</button>
          {(Object.keys(categories) as (keyof typeof categories)[]).map((key) => (
            <button type="button" key={key} aria-pressed={category === key} onClick={() => setCategory(key)}>{categories[key].label}</button>
          ))}
        </div>}
        <select className="agent-activity-topic" aria-label="活动主题" value={topic} onChange={(event) => setTopic(event.target.value as keyof typeof topics)}>
          {(Object.keys(topics) as (keyof typeof topics)[]).map((key) => <option value={key} key={key}>{topics[key].label}</option>)}
        </select>
        <label className="agent-activity-search">
          <MagnifyingGlass size={14} aria-hidden="true" />
          <input type="search" value={search} placeholder="搜索活动…" aria-label="搜索活动记录" onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>
      <div className="agent-activity-body" data-has-detail={!!inspected}>
        <ActivityRows entries={visible} selected={inspected?.id} filterKey={filterKey} onSelect={(entry) => setSelection(entry.id)} />
        {inspected && <EntryInspector key={inspected.id} entry={inspected} onLocate={onLocate} onCopy={(value) => void copy(value)} onClose={() => setSelection(compact ? undefined : null)} />}
      </div>
      <div className="agent-activity-footer">
        <span className="agent-activity-total"><Clock size={12} aria-hidden="true" />{visible.length === entries.length ? `${entries.length} 条活动` : `${visible.length} / ${entries.length} 条活动`}</span>
        <span className="agent-activity-notification" role="status">{notice}</span>
        {paused && settings.mode === 'follow' && <button type="button" className="agent-activity-resume" onClick={onResume}>恢复跟随</button>}
        <div className="agent-activity-modes" role="group" aria-label="活动反馈模式">
          {modes.map((mode) => <button type="button" key={mode.id} title={mode.title} aria-pressed={settings.mode === mode.id} onClick={() => onSettings({ ...settings, mode: mode.id })}>{mode.label}</button>)}
        </div>
      </div>
      {options && (
        <div className="agent-activity-options" aria-label="活动设置和记录管理">
          <label>动画<select aria-label="活动动画" value={settings.motion} onChange={(event) => onSettings({ ...settings, motion: event.target.value as ActivitySettings['motion'] })}>
            <option value="off">关闭</option><option value="subtle">轻微</option><option value="full">完整</option>
          </select></label>
          <label>保留条数<select aria-label="活动记录保留条数" value={settings.historyLimit} onChange={(event) => onSettings({ ...settings, historyLimit: Number(event.target.value) })}>
            {[100, 500, 1000].map((limit) => <option value={limit} key={limit}>{limit} 条</option>)}
          </select></label>
          <div className="agent-activity-option-actions">
            <button type="button" disabled={!entries.length} onClick={() => void copy(entries)}><Copy size={14} />复制活动记录</button>
            <button type="button" disabled={!entries.length} onClick={() => void exportHistory()}><DownloadSimple size={14} />导出活动记录</button>
            <button type="button" disabled={!entries.length} onClick={() => setConfirmClear(true)}><Trash size={14} />清空活动记录</button>
          </div>
          {confirmClear && <div className="agent-activity-confirm"><span>清空 {entries.length} 条活动记录？</span><button type="button" onClick={() => setConfirmClear(false)}>取消</button><button type="button" onClick={() => { onClear(); setSelection(undefined); setConfirmClear(false); setOptions(false); setNotice('已清空活动记录'); }}>清空</button></div>}
        </div>
      )}
    </section>
  );

  return (
    <div className="agent-indicator" data-motion={settings.motion} onKeyDown={(event) => event.stopPropagation()}>
      <button
        type="button"
        ref={opener}
        className="agent-capsule"
        aria-label="Agent 活动记录"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        title={capsuleActivity ? `${capsuleActivity.title} · ${capsuleActivity.summary}` : `Agent · ${status}`}
        data-state={capsuleState}
        data-kind={capsuleActivity?.category}
        onClick={() => open ? close() : setOpen(true)}
      >
        <Pulse size={14} aria-hidden="true" className="agent-capsule-glyph" />
        <strong>Agent</strong>
        <span className="agent-capsule-state" role="status">
          {capsuleActivity ? (capsuleActivity.status === 'running' ? `${capsuleActivity.title}…` : `${statuses[capsuleActivity.status].label} · ${capsuleActivity.summary}`) : status}
        </span>
        {open ? <CaretDown size={10} aria-hidden="true" /> : <CaretUp size={10} aria-hidden="true" />}
      </button>
      {state.controlled && <button type="button" className="agent-capsule-action" onClick={onRevoke}>收回控制权</button>}
      {state.enabled && <button type="button" className="agent-capsule-action" onClick={onDisconnect}>断开</button>}
      {dockTarget && createPortal(<div ref={spacer} className={layout === 'side' ? 'agent-side-spacer' : 'agent-activity-spacer'} style={layout === 'bottom' ? {height} : undefined} aria-hidden="true" />, dockTarget)}
      {panel && createPortal(panel, document.body)}
    </div>
  );
}
