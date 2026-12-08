import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ActivityEntry, ActivitySettings, ActivityVisual, GamePoint } from '../agent/activity-types';
import { activitySettings, addActivity } from '../agent/activity-history';
import type { AgentState } from '../agent/protocol';
import type { ProjectSession } from '../core/session/session';
import { captureWorkspace, animateWorkspace } from './agent-workspace-motion';

const preferenceKey = 'neonbs.agent.activity.v1';
function loadSettings() {
  try { return activitySettings(JSON.parse(localStorage.getItem(preferenceKey) ?? '{}')); }
  catch { return activitySettings(); }
}

interface Snapshot {
  entries: ActivityEntry[];
  settings: ActivitySettings;
  paused: boolean;
  visual?: ActivityVisual;
}

export function createAgentActivityStore(session: ProjectSession, root: RefObject<HTMLElement | null>,
  navigate: (entry: ActivityEntry, point?: GamePoint) => void, message: (text: string) => void) {
  let snapshot: Snapshot = { entries: [], settings: loadSettings(), paused: false };
  const listeners = new Set<() => void>();
  const frames = new Map<string, NonNullable<ReturnType<typeof captureWorkspace>>>();
  let previous: AgentState | undefined;
  let reducedMotion = false;
  let until = 0;
  const update = (patch: Partial<Snapshot>) => {
    if ((Object.keys(patch) as (keyof Snapshot)[]).every(key => snapshot[key] === patch[key])) return;
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  };
  const motion = () => reducedMotion ? 'off' : snapshot.settings.motion;
  const sameRevision = (entry: ActivityEntry) => (entry.endRevision ?? entry.revision) === session.revision;
  const closeGame = () => update({ visual: undefined });
  const reset = () => {
    frames.clear();
    until = 0;
    update({ visual: undefined, paused: false });
  };
  function record(entry: ActivityEntry) {
    const { settings, paused, visual } = snapshot;
    const entries = addActivity(snapshot.entries, entry, settings.historyLimit);
    if (entry.sessionId !== session.sessionId || settings.mode === 'silent') { update({ entries }); return; }
    const style = motion();
    if (entry.status === 'running') {
      if (style !== 'off' && entry.category === 'edit' && root.current) {
        const frame = captureWorkspace(root.current, session.project);
        if (frame) {
          if (frames.size >= 16) frames.delete(frames.keys().next().value!);
          frames.set(entry.id, frame);
        }
      }
      update({ entries });
      return;
    }
    if (entry.status !== 'success' || !['query', 'edit'].includes(entry.category)) {
      frames.delete(entry.id);
      if (entry.status === 'preview' && sameRevision(entry) && (entry.changes?.length || entry.regions?.length) && style !== 'off') {
        update({ entries, visual: { entry, motion: style } });
      } else {
        update({ entries, visual: entry.category === 'edit' && visual?.entry.status === 'preview' ? undefined : visual });
      }
      return;
    }
    if (!sameRevision(entry)) { frames.delete(entry.id); update({ entries }); return; }
    if (entry.category === 'query' && (performance.now() < until || visual?.inspectGame)) { update({ entries }); return; }
    if (entry.category === 'edit') until = performance.now() + 850;
    if (settings.mode === 'follow' && !paused && (entry.regionId || entry.patternId || entry.trackId || entry.game?.points.length))
      navigate(entry, entry.game?.points[0]);
    if (style !== 'off' && (entry.category === 'edit' || entry.range || entry.patternId || entry.game))
      update({ entries, visual: { entry, motion: style } });
    else update({ entries });
  }
  function observeStatus(state: AgentState) {
    const old = previous;
    previous = state;
    if (!old && !state.enabled) return;
    const title = old?.enabled !== state.enabled ? (state.enabled ? '已开启 Agent 控制' : '已断开 Agent')
      : state.reclaimed && !old?.reclaimed ? '已收回控制权'
      : old?.controlled !== state.controlled ? (state.controlled ? 'Agent 已取得控制权' : '控制客户端已离开')
      : old?.clients !== state.clients ? (state.clients > (old?.clients ?? 0) ? '客户端已连接' : '客户端已离开') : '';
    if (!title) return;
    const entry: ActivityEntry = { id: crypto.randomUUID(), command: 'agent.status', title, category: 'connection',
      status: 'success', sessionId: session.sessionId, revision: session.revision, startedAt: Date.now(),
      summary: state.clients + ' 个客户端' };
    update({ entries: addActivity(snapshot.entries, entry, snapshot.settings.historyLimit) });
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    getSettings: () => snapshot.settings,
    getVisual: () => snapshot.visual,
    record, observeStatus, closeGame, reset,
    suspendFollow: () => { if (snapshot.settings.mode === 'follow') update({ paused: true }); },
    resume: () => update({ paused: false }),
    setReducedMotion: (reduced: boolean) => {
      const old = motion();
      reducedMotion = reduced;
      if (motion() !== old) reset();
    },
    clear: () => { frames.clear(); update({ entries: [], visual: undefined }); },
    setSettings: (next: ActivitySettings) => {
      const settings = activitySettings(next), current = snapshot.settings;
      const changedMode = settings.mode !== current.mode || (!reducedMotion && settings.motion !== current.motion);
      if (changedMode) {
        frames.clear();
        until = 0;
      }
      update({
        settings, entries: snapshot.entries.slice(0, settings.historyLimit),
        ...(changedMode && { visual: undefined, paused: false }),
      });
      try { localStorage.setItem(preferenceKey, JSON.stringify(settings)); } catch { message('活动偏好仅在本次运行生效'); }
    },
    locate: (entry: ActivityEntry, point?: GamePoint) => {
      if (entry.sessionId !== session.sessionId) return message('这条记录来自其他工程会话');
      if (entry.game && !sameRevision(entry)) return message('工程已更改，请重新查询游戏刻');
      const target = point ?? entry.game?.points.find(p => p.distinctOnsetsAtGameTick > 1) ?? entry.game?.points[0];
      navigate(entry, target);
      const style = motion();
      if (entry.game && target) update({ visual: { entry, motion: style, inspectGame: true, gamePoint: target } });
      else if (entry.status === 'success' && sameRevision(entry) && style !== 'off') update({ visual: { entry, motion: style } });
    },
    animate: (visual: ActivityVisual, zoom: number) => {
      const { entry, inspectGame } = visual;
      if (entry.sessionId !== session.sessionId || !sameRevision(entry)) {
        closeGame();
        return;
      }
      if (inspectGame) return;
      const timer = window.setTimeout(() => {
        if (snapshot.visual === visual) closeGame();
      }, entry.status === 'preview' ? 6500 : 1200);
      const frame = frames.get(entry.id);
      frames.delete(entry.id);
      const stop = root.current ? animateWorkspace(root.current, session.project, zoom, visual, frame) : undefined;
      return () => { clearTimeout(timer); stop?.(); };
    },
  };
}

export type AgentActivityStore = ReturnType<typeof createAgentActivityStore>;

export function useAgentActivity(session: ProjectSession, root: RefObject<HTMLElement | null>,
  navigate: (entry: ActivityEntry, point?: GamePoint) => void, message: (text: string) => void) {
  const latest = useRef({ navigate, message });
  latest.current = { navigate, message };
  const [activity] = useState(() => createAgentActivityStore(session, root,
    (entry, point) => latest.current.navigate(entry, point), text => latest.current.message(text)));
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const update = () => activity.setReducedMotion(!!media?.matches);
    update();
    media?.addEventListener?.('change', update);
    const interrupt = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.agent-activity-panel,.agent-indicator')) return;
      activity.suspendFollow();
    };
    const events = ['pointerdown', 'wheel', 'keydown'];
    events.forEach(name => window.addEventListener(name, interrupt, true));
    return () => {
      media?.removeEventListener?.('change', update);
      events.forEach(name => window.removeEventListener(name, interrupt, true));
    };
  }, [activity]);
  useEffect(() => activity.reset(), [activity, session.sessionId]);
  return activity;
}
