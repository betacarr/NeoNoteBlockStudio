import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pianoRollImage } from './piano-roll-review';
import { dispatch } from '../agent/renderer-host';
import { beginActivity, finishActivity } from '../agent/activity';
import type { ActivityEntry } from '../agent/activity-types';
import type { AgentRequestContext, AgentState, Reply, Request } from '../agent/protocol';
import type { EditorSelection } from '../core/editor-selection';
import { normalizeEditorSelection } from '../core/editor-selection';
import { requireEdit, EditError } from '../core/session/origin';
import type { BatchTrace, ProjectSession, SessionEvent } from '../core/session/session';
import { exportMidi } from '../core/midi';
import { exportNbs } from '../core/nbs';
import { saveNbsx } from '../core/container';
import { createTempoMap } from '../core/time';
import { createMeterMap } from '../core/meter';
import { toTick, type TimeInput } from '../core/commands/time-input';
import { tickRange, pageOf } from '../core/query/snapshot';
import type { AudioEngine } from '../audio/engine';
import type { Project, BackendId } from '../core/types';
import { lookup } from '../core/commands/command';

const initial: AgentState = { enabled: false, clients: 0, controlled: false, renderSeconds: 60 };
interface UI {
  selection: () => EditorSelection;
  select: (s: EditorSelection, reveal: boolean) => void;
  busy: () => boolean;
  onEdit: (e: SessionEvent) => void;
  onActivity?: (e: ActivityEntry) => void;
  engine: AudioEngine;
  prepare: () => Promise<unknown>;
  play: () => Promise<void>;
  playbackGeneration: () => number;
  stop: () => void;
  seek: (tick: number) => void;
  filePath?: string;
  forSave: (p: Project) => Project;
  saved: (p: Project, path: string) => void;
  message: (s: string) => void;
}
interface Args extends Partial<EditorSelection> {
  at: TimeInput;
  range?: { start: TimeInput; end: TimeInput };
  tracks?: string[];
  soloTracks?: string[];
  name?: string;
  format?: 'wav' | 'ogg' | 'mp3';
  engine?: BackendId;
  sampleRate?: number;
  soundfontId: string;
  page?: number;
  limit?: number;
}
export function useAgentControl(session: ProjectSession, ui: UI) {
  const api = window.desktop?.agent,
    [state, setState] = useState<AgentState>(initial),
    latest = useRef(ui),
    status = useRef(initial);
  latest.current = ui;
  const updateStatus = useCallback((next: AgentState) => {
    const old = status.current;
    status.current = next;
    // Per-request lastActivity updates reach the activity panel through onActivity.
    if (old.enabled !== next.enabled || old.clients !== next.clients || old.controlled !== next.controlled ||
      old.reclaimed !== next.reclaimed || old.outputDirectory !== next.outputDirectory || old.renderSeconds !== next.renderSeconds)
      setState(next);
  }, []);
  const sessionId = session.sessionId, projectId = session.project.id;
  useLayoutEffect(() => {
    if (!api) return;
    let active = true;
    void api.bindProject(sessionId, projectId, ui.filePath).then(next => {
      if (active) updateStatus(next);
    }).catch(error => latest.current.message(String(error)));
    return () => { active = false; };
  }, [api, sessionId, projectId, ui.filePath, updateStatus]);
  useEffect(() => {
    if (!api) return;
    let alive = true,
      rendering = false;
    const pointers = new Set<number>();
    const update = (s: AgentState) => { if (alive) updateStatus(s); };
    const offStatus = api.onStatus(update);
    const down = (e: PointerEvent) => {
      // Playback controls do not edit the project. Don't acquire its write
      // guard even while a transport button is held or the audio is starting.
      if (e.composedPath().some(target =>
        target instanceof Element && target.hasAttribute('data-agent-transport-only'))) return;
      pointers.add(e.pointerId);
      session.gesture = true;
    };
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      session.gesture = !!pointers.size;
    };
    // On window re-entry a mouse release can be observed only as buttons=0.
    // Release that pointer alone; another pointer may still be editing.
    const resumePointer = (e: PointerEvent) => {
      if (e.buttons === 0 && pointers.has(e.pointerId)) up(e);
    };
    const clear = () => {
      pointers.clear();
      session.gesture = false;
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('pointermove', resumePointer, true);
    window.addEventListener('blur', clear);
    const offChange = session.subscribe((e) => {
      if (e.origin === 'agent') latest.current.onEdit(e);
      if (status.current.enabled) api.changed(e);
    });
    const pendingActivity = new Map<string, ActivityEntry>();
    const report = (collect: () => ActivityEntry) => {
      if (!alive || !latest.current.onActivity) return;
      try {
        latest.current.onActivity(collect());
      } catch (error) {
        console.warn('Could not display Agent activity', error);
      }
    };
    const handle = async (ticket: string, req: Request) => {
      const owner = session.sessionId;
      if (!(await api.claim(ticket, owner)) || owner !== session.sessionId) return;
      const view = latest.current;
      const entry = pendingActivity.get(ticket);
      const before = session.project, selectionRegionId = view.selection().regionId;
      let trace: BatchTrace | undefined;
      const response = await dispatch(session, req, {
        selection: view.selection,
        busy: view.busy,
        action: async (name, input) => {
          const a = input as Args,
            p = session.project,
            sessionId = session.sessionId,
            revision = session.revision;
          const generation = view.playbackGeneration();
          const check = () => {
            requireEdit(session.sessionId === sessionId, 'SESSION_CHANGED', '工程已切换');
            requireEdit(session.revision === revision, 'REVISION_CONFLICT', '工程已变更');
            if (name !== 'analysis.report')
              requireEdit(!session.gesture && !latest.current.busy(), 'BUSY_USER_GESTURE', '用户正在编辑');
          };
          if (name === 'query.soundfonts') return api.banks();
          if (name === 'query.presets') return pageOf(await view.engine.soundfont.presets(a.soundfontId), a);
          if (name === 'selection.set' || name === 'view.reveal') {
            if (a.trackId) lookup(p.tracks, a.trackId);
            if (a.regionId) lookup(p.regions, a.regionId);
            if (a.audioClipId) lookup(p.audioClips, a.audioClipId);
            const sel = normalizeEditorSelection(p, {
              noteIds: [],
              focus: 'arrangement',
              ...a,
              ...(a.audioClipId && !a.audioClipIds ? { audioClipIds: [a.audioClipId] } : {}),
            });
            requireEdit(!a.noteIds || sel.noteIds.length === a.noteIds.length, 'NOT_FOUND', '部分音符不属于目标片段');
            requireEdit(!a.regionIds || sel.regionIds?.length === a.regionIds.length, 'NOT_FOUND', '找不到全部片段');
            requireEdit(
              !a.audioClipIds || sel.audioClipIds?.length === a.audioClipIds.length,
              'NOT_FOUND',
              '找不到全部音频片段',
            );
            session.selection = sel;
            view.select(sel, name === 'view.reveal');
            return sel;
          }
          if (name === 'transport.stop') {
            view.stop();
            return {};
          }
          if (name === 'transport.play') {
            await view.play();
            return {};
          }
          if (name === 'transport.seek') {
            const tick = toTick(p, a.at);
            view.seek(tick);
            return { tick };
          }
          const output = (filename: string, bytes: Uint8Array) => {
            check();
            return api.output(ticket, view.filePath, filename, bytes);
          };
          if (name === 'render.pianoRollImage') {
            const t = lookup(p.tracks, a.trackId!),
              r = tickRange(p, a.range!);
            return output(
              a.name ?? 'piano-roll-' + ticket.slice(0, 8) + '.png',
              await pianoRollImage(p, t.id, r.start, r.end),
            );
          }
          if (name === 'project.save' || name === 'project.saveAs') {
            requireEdit(name !== 'project.save' || view.filePath, 'VALIDATION_FAILED', '当前工程没有保存路径');
            const result = await output(a.name ?? 'project.nbsx', saveNbsx(view.forSave(p)));
            if (session.sessionId === sessionId) view.saved(p, result.path);
            return result;
          }
          if (name === 'export.midi' || name === 'export.nbs') {
            const result = name === 'export.midi' ? exportMidi(p) : exportNbs(p, 5, 'bpm-7.5');
            return { ...(await output(a.name!, result.bytes)), diagnostics: result.diagnostics };
          }
          requireEdit(!rendering, 'LIMIT_EXCEEDED', '前一笔渲染尚未完成');
          rendering = true;
          try {
            const range = a.range ? tickRange(p, a.range) : { start: 0, end: createMeterMap(p).barTick(5) };
            const tempo = createTempoMap(p);
            requireEdit(
              tempo.seconds(range.end) - tempo.seconds(range.start) <= status.current.renderSeconds + 1e-8,
              'LIMIT_EXCEEDED',
              '审阅范围超出时长上限',
            );
            const available = a.tracks ?? p.tracks.map((t) => t.id),
              page = pageOf(available, { page: a.page, limit: Math.min(a.limit ?? 16, 64) });
            const ids = name === 'analysis.report' ? page.items : available;
            for (const id of [...ids, ...(a.soloTracks ?? [])]) lookup(p.tracks, id);
            const total = name === 'render.stems' ? ids.length : 1;
            requireEdit(total <= 64, 'LIMIT_EXCEEDED', '一次最多渲染 64 个分轨');
            await view.prepare();
            check();
            const render = async (target?: string) => {
              requireEdit(await api.claim(ticket, owner), 'UNAVAILABLE', '审阅请求已取消');
              check();
              const selected = new Set(target ? [target] : ids),
                solo = new Set(a.soloTracks ?? []),
                hasSolo = p.tracks.some((t) => t.solo);
              const tracks = p.tracks.map((t) => ({
                ...t,
                muted:
                  !selected.has(t.id) ||
                  (target || a.soloTracks ? false : t.muted || (hasSolo && !t.solo)) ||
                  (!!a.soloTracks && !solo.has(t.id)),
                solo: false,
                ...(a.engine ? { monitor: { ...t.monitor, backend: a.engine } } : {}),
              }));
              const snapshot = { ...p, tracks, audio: { ...p.audio, sampleRate: a.sampleRate ?? p.audio.sampleRate } };
              const { wav, ...stats } = await view.engine.renderRange(
                snapshot,
                range.start,
                range.end,
                status.current.renderSeconds,
              );
              check();
              if (name === 'analysis.report') return { trackId: target, ...stats };
              if (name === 'transport.audition') {
                requireEdit(await api.claim(ticket, owner), 'CONTROL_HELD', '控制权已收回');
                requireEdit(generation === view.playbackGeneration(), 'UNAVAILABLE', '试听已停止');
                check();
                await view.engine.auditionRendered(wav);
                return stats;
              }
              const prefix = a.name?.replace(/\.(?:wav|mp3|ogg)$/i, '') ?? 'review-' + ticket.slice(0, 8);
              const filename =
                prefix + (target ? '-' + String(ids.indexOf(target) + 1).padStart(2, '0') : '') + '.' + (a.format ?? 'wav');
              return { ...(await output(filename, wav)), ...stats, trackId: target };
            };
            if (name === 'analysis.report') {
              const trackPeaks = [];
              for (const id of ids) trackPeaks.push(await render(id));
              return { range, trackPeaks, nextPage: page.nextPage };
            }
            if (name !== 'render.stems') return await render();
            const stems = [];
            for (const id of ids) stems.push(await render(id));
            return { stems };
          } finally {
            rendering = false;
          }
        },
      }, entry ? (next) => { trace = next; } : undefined);
      const after = session.project, endRevision = session.revision, finishedAt = Date.now();
      if ((await api.reply(ticket, response)) && entry && pendingActivity.delete(ticket))
        report(() => finishActivity(entry, response, {
          before, after, selectionRegionId, endRevision, finishedAt, dryRun: req.params?.dryRun === true, trace,
        }));
    };
    const offRequest = api.onRequest((t, r, context: AgentRequestContext) => {
      report(() => {
        const entry = beginActivity(session, r, context);
        pendingActivity.set(t, entry);
        return entry;
      });
      void handle(t, r).catch(async (e) => {
        const failure: Reply = {
          jsonrpc: '2.0',
          id: r.id,
          error: { code: -32000, message: String(e), data: { code: e instanceof EditError ? e.code : 'UNAVAILABLE' } },
        };
        const entry = pendingActivity.get(t);
        if ((await api.reply(t, failure).catch(() => false)) && entry && pendingActivity.delete(t))
          report(() => finishActivity(entry, failure, { before: session.project, after: session.project, endRevision: session.revision }));
      });
    });
    const offActivity = api.onActivity(({ context, request, reply, finishedAt }) => {
      const running = pendingActivity.get(context.ticket);
      pendingActivity.delete(context.ticket);
      let entry = running;
      if (!entry) report(() => (entry = beginActivity(session, request, context)));
      if (entry) {
        const current = entry;
        report(() => finishActivity(current, reply, { before: session.project, after: session.project, endRevision: session.revision, finishedAt }));
      }
    });
    return () => {
      alive = false;
      offRequest();
      offActivity();
      offChange();
      offStatus();
      pendingActivity.clear();
      clear();
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('pointermove', resumePointer, true);
      window.removeEventListener('blur', clear);
    };
  }, [api, session, updateStatus]);
  return {
    state,
    update: (action: Promise<AgentState>) => {
      void action.then(updateStatus).catch((e) => ui.message(String(e)));
    },
  };
}
