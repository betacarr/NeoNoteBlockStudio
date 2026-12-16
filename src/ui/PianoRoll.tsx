import type { PitchRowMode } from '../core/note-filter';
import { canvasTokens } from './canvas-tokens';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Instrument, Note, Pattern, Region, ShortcutPreset, Track } from '../core/types';
import { clamp, newNote } from '../core/project';
import { INSTRUMENTS, inNoteBlockRange, noteBlockMidiRange, noteName } from '../core/instruments';
import type { MeterMap } from '../core/meter';
import { dragNotes, dragPlacedNote, noteResizeHandleWidth, planRegionTrim, regionSourceRanges } from '../core/editor-interaction';
import { velocityBounds, constrainVelocityDelta, changeNoteVelocities, type VelocityMode } from '../core/note-velocity';
import { EditorScrollbar } from './EditorScrollbar';
import { noteAt, notesAlongStroke, type Point } from './piano-hit-test';
import { DrumRowHeaders, type DrumRowTarget } from './DrumRowHeaders';
import { DRUM_MIN_ROW_HEIGHT, clampPianoZoom, planPianoView, planPianoRowZoom, pianoRowHeaderWidth, pianoGridTick, pianoGridX, type DrumRowLabel } from './piano-view';
import { PianoNoteIndex } from './piano-note-index';
import { previewPianoNotes } from './piano-preview';
import { NoteDeletionFeedback, deletionFeedbackCandidates } from './note-deletion-feedback';
import { PIANO_DRAW_FEEDBACK_MS, PIANO_PASTE_FEEDBACK_MS, type PianoEditFeedback } from './piano-edit-feedback';
import type { ActivityVisual, GamePoint } from '../agent/activity-types';
import type { TempoMap } from '../core/time';
import { paintPianoAgentNotes, paintPianoAgentUnderlay, pianoAgentDuration, pianoAgentFrame, pianoAgentMatches, pianoAgentNote, planPianoAgentActivity, type PianoAgentPlan } from './piano-agent-activity';
import { planPianoGameInspection } from './piano-game-tick';
import { PianoGameTickRuler } from './PianoGameTickRuler';

export type Tool = 'draw' | 'select' | 'erase';
interface Props {
  drumRows?: DrumRowLabel[];
  editingDrum?: number;
  onEditDrum?: (target: DrumRowTarget) => void;
  instruments?: readonly Instrument[];
  multi?: import('../core/multi-roll').MultiRoll;
  isolated?: boolean;
  onSelectRows?: (from:number,to:number,mode:PitchRowMode) => ReadonlySet<string> | undefined;
  onToggleSource?: (noteId?: string) => void;
  pattern: Pattern; track: Track; ppq: number; selected: Set<string>; tool: Tool;
  snap: number; noteLength: number; zoom: number; playhead: number; meter: MeterMap; origin: number;
  preset: ShortcutPreset; region?: Region;
  viewKey?: string; viewRequest?: { id: number; mode: 'all' | 'selection' };
  editFeedback?: PianoEditFeedback;
  agentVisual?: ActivityVisual;
  tempo?: TempoMap;
  onCloseAgentGame?: () => void;
  /** Empty mapped tracks locate their trigger register without adding source notes. */
  guidePitches?: number[];
  gestureOwner?: object; getGestureOwner?: () => object;
  onPrepareGesture?: () => boolean;
  onZoom: (zoom: number) => void; onSelect: (ids: Set<string>) => void;
  rowHeight?: number; onRowHeight?: (height: number) => void;
  onMuteNotes?: (ids:ReadonlySet<string>) => void;
  onEdit: (label: string, change: (notes: Note[]) => Note[]) => void | boolean;
  onAudition: (midi: number, note?: Note) => void; onFocus: () => void; onSeek: (tick: number) => void;
  onTrimRegion: (id: string, edge: 'start' | 'end', tick: number) => void;
}
interface PitchRows {
  from:number; to:number; mode:PitchRowMode;
  selected:ReadonlySet<string>; view?:string;
}
interface Drag {
  rows?:PitchRows;
  kind: 'rows' | 'draw' | 'move' | 'resize' | 'select' | 'erase' | 'velocity' | 'seek' | 'pan' | 'trim-start' | 'trim-end';
  origin: { x: number; y: number }; point: { x: number; y: number };
  scroll: { x: number; y: number }; pointerId: number;
  notes: Note[]; ids: Set<string>; added?: Note; anchorTick: number; deltaTick: number; deltaPitch: number; value: number;
  region?: Region; patch?: Partial<Region>;
  moved?: boolean;
  seekTick?: number;
  selectionBefore: Set<string>;
  target: { patternId: string; trackId: string; region: Region | undefined; owner?: object };
  erasePoint?: Point;
  selection?: PianoNoteIndex;
  velocityMode?: VelocityMode;
  velocityBounds?: ReturnType<typeof velocityBounds>;
  copyIds?: Map<string, string>;
  copiedSelection?: Set<string>;
}
interface NoteContextMenu {
  x: number; y: number; ids: Set<string>; notes: Note[]; patternId: string; trackId: string; region?: Region; owner?: object;
}
type LocalEditAction = { kind: 'draw'; id: string } | { kind: 'delete'; ids: ReadonlySet<string> };
type PasteAction = Extract<PianoEditFeedback['action'], { kind: 'paste' }>;
const TIMELINE = 26, RULER = 42, ROW = 18, VELOCITY = 78;
const black = (midi: number) => [1, 3, 6, 8, 10].includes(midi % 12);

const DENSE_ROLL_MIN = 1_500;

export function PianoRoll(props: Props) {
  const canvasId = useId();
  const canvas = useRef<HTMLCanvasElement>(null), container = useRef<HTMLDivElement>(null);
  const size = useRef({ width: 800, height: 400 });
  // Keep the pitch grid usable when the mixer shares a short window.
  const velocityHeight = () => clamp(size.current.height - RULER - 60, 34, VELOCITY);
  const scroll = useRef({ x: 0, y: (127 - 84) * ROW });
  const rowHeight = useRef(ROW);
  const [viewport, setViewport] = useState({ width: 800, height: 400, x: 0, y: scroll.current.y, rowHeight: ROW });
  const navigation = useRef<{ measured: boolean; key?: string; request?: number }>({ measured: false });
  const pendingView = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const previousZoom = useRef(props.zoom), syncNavigation = useRef<() => void>(() => {});
  const drag = useRef<Drag | null>(null);
  type SourceClick = { pattern: Pattern; id?: string };
  const sourceClicks = useRef<{first?:SourceClick;second?:SourceClick}>({});
  useLayoutEffect(() => { sourceClicks.current = {}; }, [props.pattern, props.tool]);
  const pitchAnchor = useRef<{ midi:number; selected:ReadonlySet<string> } | undefined>(undefined);
  useLayoutEffect(() => {
    pitchAnchor.current = undefined;
  }, [props.viewKey, props.pattern, props.track.id, props.gestureOwner, props.preset]);
  const rowIntent = (p:Props, midi:number, e:Pick<React.MouseEvent,'ctrlKey'|'metaKey'|'shiftKey'>):PitchRows => {
    const anchor = pitchAnchor.current;
    return {
      from:e.shiftKey && anchor && anchor.selected===p.selected ? anchor.midi : midi, to:midi,
      mode:e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'add' : 'replace',
      selected:p.selected, view:p.viewKey,
    };
  };
  const finishRows = (p:Props, rows:PitchRows) => {
    if (rows.selected!==p.selected || rows.view!==p.viewKey || p.track.locked) return;
    const next=p.onSelectRows?.(rows.from,rows.to,rows.mode);
    pitchAnchor.current=next ? {midi:rows.from,selected:next} : undefined;
  };
  const selectTrigger = (midi:number, e:React.MouseEvent) => {
    if (drag.current) return;
    const before=current.current;
    let ready=false;
    flushSync(()=>{
      if (current.current.onPrepareGesture?.()===false) return;
      canvas.current?.focus({preventScroll:true});
      current.current.onFocus();
      ready=true;
    });
    const p=current.current;
    if (!ready || p.viewKey!==before.viewKey || p.pattern.id!==before.pattern.id ||
        p.track.id!==before.track.id || !p.drumRows || p.getGestureOwner && p.getGestureOwner()!==p.gestureOwner) return;
    finishRows(p,rowIntent(p,midi,e));
  };
  const animation = useRef(0);
  const deletion = useRef(new NoteDeletionFeedback());
  const feedbackAnimation = useRef(0), reducedMotion = useRef(true);
  const agentAnimation = useRef(0);
  const agentExpiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const agentFeedback = useRef<{ entry: ActivityVisual['entry']; key: string; start: number; plan?: PianoAgentPlan } | undefined>(undefined);
  const drawFeedback = useRef(new Map<string, number>());
  const pasteFeedback = useRef<{ bounds: PasteAction['bounds']; until: number } | null>(null);
  const pendingLocalFeedback = useRef<{ notes: readonly Note[]; action: LocalEditAction } | null>(null);
  const consumedFeedback = useRef(new WeakSet(props.editFeedback ? [props.editFeedback] : []));
  const erasePreviewed = useRef(new Set<string>());
  const feedbackSource = useRef(props.pattern.notes);
  const feedbackOwner = useRef<unknown[]>([]);
  const feedbackFrame = useRef<{ index: PianoNoteIndex; selected: ReadonlySet<string> } | undefined>(undefined);
  const current = useRef(props); current.current = props;
  const gameEntry = props.agentVisual?.inspectGame ? props.agentVisual.entry : undefined;
  const gamePoint = props.agentVisual?.gamePoint;
  const gameInspection = useMemo(() => gameEntry && planPianoGameInspection(gameEntry, props.pattern.id, props.track.id, props.pattern.length, props.region, gamePoint),
    [gameEntry, props.pattern.id, props.track.id, props.pattern.length, props.region, gamePoint]);
  const gameNotes = useMemo(() => new Map(gameInspection?.points.map(point => [point.id, point])), [gameInspection]);
  const [contextMenu, setContextMenu] = useState<NoteContextMenu | null>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  // Keep only the current immutable source index, rather than retaining one per undo state.
  const indexedNotes = useRef<PianoNoteIndex | undefined>(undefined);
  const noteIndex = () => {
    const notes = current.current.pattern.notes;
    if (indexedNotes.current?.notes !== notes) indexedNotes.current = new PianoNoteIndex(notes);
    return indexedNotes.current;
  };
  const drawRef = useRef<() => void>(() => {});
  const paintRef = useRef<() => void>(() => {});
  const pendingPaint = useRef<number | null>(null);
  // One viewport-sized bitmap at most. Never retain cached frames per zoom,
  // project revision or scroll position.
  const backing = useRef<{ key: unknown[]; surface?: HTMLCanvasElement; ready: boolean } | undefined>(undefined);
  function clearEditFeedback() {
    deletion.current.clear(); erasePreviewed.current.clear();
    drawFeedback.current.clear(); pasteFeedback.current = null; pendingLocalFeedback.current = null;
    cancelAnimationFrame(feedbackAnimation.current); feedbackAnimation.current = 0;
  }
  function animateFeedback() {
    if (feedbackAnimation.current || reducedMotion.current || !(deletion.current.size || drawFeedback.current.size || pasteFeedback.current)) return;
    feedbackAnimation.current = requestAnimationFrame(() => {
      feedbackAnimation.current = 0; drawRef.current();
    });
  }
  function stopAgentFeedback() {
    if (agentAnimation.current) { cancelAnimationFrame(agentAnimation.current); agentAnimation.current = 0; }
    if (agentExpiry.current !== undefined) clearTimeout(agentExpiry.current);
    agentExpiry.current = undefined;
  }
  function editWithFeedback(p: Props, label: string, change: (notes: Note[]) => Note[], action?: LocalEditAction) {
    if (action && !reducedMotion.current) pendingLocalFeedback.current = { notes: p.pattern.notes, action };
    const accepted = p.onEdit(label, change) !== false;
    if (!accepted && action) pendingLocalFeedback.current = null;
    return accepted;
  }
  const keyboardWidth = () => pianoRowHeaderWidth(!!current.current.drumRows);
  const scale = () => current.current.zoom / current.current.ppq;
  const step = () => current.current.snap ? current.current.ppq * 4 / current.current.snap : 1;
  const snap = (tick: number) => Math.max(0, current.current.meter.snap(current.current.origin + tick, step()) - current.current.origin);
  const position = (e: { clientX: number; clientY: number }) => { const rect = canvas.current!.getBoundingClientRect(); return { x: e.clientX - rect.left, y: e.clientY - rect.top }; };
  const toTick = (x: number) => Math.max(0, pianoGridTick(x, scroll.current.x, current.current.ppq, current.current.zoom, keyboardWidth()));
  const toPitch = (y: number) => clamp(127 - Math.floor((y - RULER + scroll.current.y) / rowHeight.current), 0, 127);
  const rectFor = (note: Pick<Note, 'tick' | 'duration' | 'midi'>) => ({ x: pianoGridX(note.tick, scroll.current.x, current.current.ppq, current.current.zoom, keyboardWidth()), y: RULER + (127 - note.midi) * rowHeight.current - scroll.current.y, width: Math.max(6, note.duration * scale()), height: Math.max(1, rowHeight.current - 2) });
  const rawTick = (x: number) => pianoGridTick(x, scroll.current.x, current.current.ppq, current.current.zoom, keyboardWidth());
  const queryFor = (x1: number, y1: number, x2: number, y2: number) => {
    const start = rawTick(Math.min(x1, x2)), end = rawTick(Math.max(x1, x2));
    // Inverse pixel conversion can round across a closed edge, especially far from zero.
    const pad = Number.EPSILON * 8 * Math.max(1, Math.abs(start), Math.abs(end), scroll.current.x / scale());
    return { start: start - pad, end: end + pad,
      low: Math.max(0, 126 - Math.ceil((Math.max(y1, y2) - RULER + scroll.current.y) / rowHeight.current)),
      // Bodies keep a one-pixel hit area even when many pitch rows fit in one pixel.
      high: Math.min(127, 128 - Math.floor((Math.min(y1, y2) - RULER + scroll.current.y - Math.max(1, rowHeight.current)) / rowHeight.current)),
      minimumDuration: 6 / scale(),
    };
  };
  const hit = (x: number, y: number) => noteAt(noteIndex().query(queryFor(x, y, x, y)), x, y, rectFor);
  const validDrag = (active: Drag) => {
    const p = current.current;
    return active.target.patternId === p.pattern.id && active.target.trackId === p.track.id && active.target.region === p.region && active.notes === p.pattern.notes
      && active.target.owner === p.gestureOwner && (!p.getGestureOwner || p.getGestureOwner() === active.target.owner)
      && (!active.rows || active.rows.selected === p.selected && active.rows.view === p.viewKey)
      && (!p.track.locked || active.kind === 'pan' || active.kind === 'seek');
  };
  function cancelDrag(restoreSelection = true) {
    const active = drag.current; if (!active) return;
    if (active.kind === 'erase') { deletion.current.remove(erasePreviewed.current); erasePreviewed.current.clear(); }
    drag.current = null; cancelAnimationFrame(animation.current); animation.current = 0;
    const element = canvas.current;
    if (element) { element.style.cursor = ''; if (element.hasPointerCapture(active.pointerId)) element.releasePointerCapture(active.pointerId); }
    if (restoreSelection && !active.rows && validDrag(active)) current.current.onSelect(new Set(active.selectionBefore));
    drawRef.current();
  }
  const viewportWidth = () => Math.max(1, size.current.width - keyboardWidth());
  const viewportHeight = () => Math.max(1, size.current.height - RULER - velocityHeight());
  const previewRegion = () => {
    const active = drag.current;
    return active?.region && active.patch ? { ...active.region, ...active.patch } : current.current.region;
  };
  const playbackBounds = (region = previewRegion()) => {
    const active = drag.current, original = active?.region ?? region;
    let start = original ? original.loop ? original.offset % Math.max(1, current.current.pattern.length) : original.offset : 0;
    let end = start + (original?.length ?? current.current.pattern.length);
    if (active?.kind === 'trim-start') start += active.deltaTick;
    if (active?.kind === 'trim-end') end += active.deltaTick;
    return { start, end };
  };
  const contentWidth = () => {
    const p = current.current, active = drag.current;
    const notesEnd = noteIndex().maxEnd;
    const draftEnd = active?.kind === 'draw' && active.added ? active.added.tick + Math.max(0, active.deltaTick) + active.added.duration
      : active?.kind === 'move' || active?.kind === 'resize' ? notesEnd + Math.max(0, active.deltaTick) : 0;
    const end = Math.max(p.pattern.length, notesEnd, draftEnd, playbackBounds().end);
    const firstEnd = p.meter.at(p.origin + end).barEnd;
    return Math.max(viewportWidth(), (p.meter.at(firstEnd).barEnd - p.origin) * scale());
  };
  const publishViewport = () => setViewport(previous => previous.width === size.current.width && previous.height === size.current.height && previous.x === scroll.current.x && previous.y === scroll.current.y && previous.rowHeight === rowHeight.current ? previous : { ...size.current, ...scroll.current, rowHeight: rowHeight.current });
  const setScroll = (x: number, y: number) => {
    const next = { x: clamp(x, 0, Math.max(0, contentWidth() - viewportWidth())), y: clamp(y, 0, Math.max(0, rowHeight.current * 128 - viewportHeight())) };
    const changed = next.x !== scroll.current.x || next.y !== scroll.current.y;
    scroll.current = next;
    if (changed) { publishViewport(); drawRef.current(); }
    return changed;
  };
  const resizeRows = (value: number, anchor = viewportHeight() / 2) => {
    cancelDrag();
    const plan = planPianoRowZoom(rowHeight.current, current.current.drumRows ? Math.max(DRUM_MIN_ROW_HEIGHT,value) : value, scroll.current.y, viewportHeight(), anchor);
    rowHeight.current = plan.rowHeight;
    if (pendingView.current) pendingView.current.y = plan.y;
    setScroll(scroll.current.x, plan.y); publishViewport(); drawRef.current();
    current.current.onRowHeight?.(plan.rowHeight);
  };
  const applyView = (mode: 'locate' | 'all' | 'selection') => {
    const p = current.current;
    let notes = p.pattern.notes;
    if (!notes.length && p.drumRows && mode !== 'selection') notes = (p.drumRows.filter(row => row.mapped).map(row => row.midi).length ? p.drumRows.filter(row => row.mapped).map(row => row.midi) : p.guidePitches?.length ? p.guidePitches : [36,38,42,46]).map(midi => newNote(0,midi));
    if (!notes.length && p.guidePitches?.length && mode !== 'selection') notes = p.guidePitches.map(midi => newNote(0, midi));
    if (mode === 'selection') { notes = notes.filter(note => p.selected.has(note.id)); if (!notes.length) return; }
    let startTick: number | undefined;
    if (mode === 'locate' && p.region) {
      const ranges = regionSourceRanges(p.pattern.length, p.region);
      const audible = notes.filter(note => ranges.some(range => note.tick >= range.start && note.tick < range.end));
      if (audible.length) notes = audible;
      const phase = p.region.loop ? p.region.offset % Math.max(1, p.pattern.length) : p.region.offset;
      startTick = notes.reduce((first, note) => note.tick >= phase ? Math.min(first, note.tick) : first, Infinity);
      if (!Number.isFinite(startTick)) startTick = notes.length ? undefined : phase;
    }
    // View-only actions must not change selection or create project history.
    cancelDrag();
    const plan = planPianoView({ drums: !!p.drumRows, notes, ppq: p.ppq, width: viewportWidth(), height: viewportHeight(), zoom: p.zoom, mode: mode === 'locate' ? 'locate' : 'fit', startTick });
    rowHeight.current = plan.rowHeight;
    if (plan.zoom === p.zoom) { pendingView.current = null; setScroll(plan.x, plan.y); }
    else { pendingView.current = plan; p.onZoom(plan.zoom); }
    p.onRowHeight?.(plan.rowHeight);
    publishViewport(); drawRef.current();
  };
  syncNavigation.current = () => {
    if (!navigation.current.measured) return;
    const p = current.current, key = p.viewKey ?? `${p.track.id}:${p.pattern.id}:${p.region?.id ?? ''}`;
    if (navigation.current.key !== key) {
      cancelDrag(false); navigation.current.key = key; navigation.current.request = p.viewRequest?.id; applyView(p.multi ? 'all' : 'locate');
    } else if (p.viewRequest && p.viewRequest.id !== navigation.current.request) {
      navigation.current.request = p.viewRequest.id; applyView(p.viewRequest.mode);
    }
  };
  const placedNote = (active: Drag) => active.added && dragPlacedNote(active.added, current.current.preset, active.deltaTick, active.deltaPitch, snap(toTick(active.point.x)) + step());
  const locateGamePoint = (point: GamePoint) => {
    const p = current.current;
    const x = point.localTick * scale() - viewportWidth() * .38;
    const y = (127 - point.midi + .5) * rowHeight.current - viewportHeight() * .5;
    cancelDrag();
    setScroll(x, y);
    p.onSeek(point.absoluteTick);
  };

  // Wheel events, React layout, scrollbar publication and ResizeObserver can
  // invalidate one viewport several times in the same frame. Use the latest
  // committed coordinates, not an intermediate zoom or a stale selection.
  drawRef.current = () => {
    const p = current.current;
    if (!p.multi || p.pattern.notes.length < DENSE_ROLL_MIN) {
      if (pendingPaint.current !== null) cancelAnimationFrame(pendingPaint.current);
      pendingPaint.current = null;
      paintRef.current();
    } else if (pendingPaint.current === null) {
      pendingPaint.current = requestAnimationFrame(() => {
        pendingPaint.current = null;
        paintRef.current();
      });
    }
  };
  useLayoutEffect(() => () => {
    if (pendingPaint.current !== null) cancelAnimationFrame(pendingPaint.current);
    pendingPaint.current = null;
  }, []);
  paintRef.current = () => {
    const element = canvas.current; if (!element) return;
    const context = element.getContext('2d'); if (!context) return;
    const { width: w, height: h } = size.current, p = current.current, active = drag.current, ROW = rowHeight.current;
    const rowLabels = new Map(p.drumRows?.map(row => [row.midi, row]) ?? []);
    const rootMidi = (p.instruments ?? INSTRUMENTS).find(instrument => instrument.id === p.track.instrumentId)?.rootMidi ?? 66;
    // gestureOwner changes on ordinary commits; it is deliberately not an
    // animation scope. Document navigation is represented by viewKey instead.
    const now = performance.now(), owner = [p.viewKey,p.pattern.id,p.track.id,p.region?.id,!!p.drumRows];
    const changedOwner = owner.some((value,index) => value !== feedbackOwner.current[index]);
    const external = p.editFeedback && !consumedFeedback.current.has(p.editFeedback) ? p.editFeedback : undefined;
    if (external) consumedFeedback.current.add(external);
    if (changedOwner) {
      clearEditFeedback(); feedbackOwner.current = owner; feedbackSource.current = p.pattern.notes;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (element.width !== Math.round(w * dpr) || element.height !== Math.round(h * dpr)) { element.width = Math.round(w * dpr); element.height = Math.round(h * dpr); }
    context.setTransform(dpr, 0, 0, dpr, 0, 0); context.clearRect(0, 0, w, h);
    const colors = canvasTokens();
    const velocityLane = velocityHeight(), noteBottom = h - velocityLane;
    const dense = !!p.multi && p.pattern.notes.length >= DENSE_ROLL_MIN;
    const drawMarquee = () => {
      if (active?.kind === 'select') {
        context.strokeStyle = colors['accent']; context.fillStyle = colors['accent-soft'];
        const origin = { x: active.origin.x + active.scroll.x - scroll.current.x, y: active.origin.y + active.scroll.y - scroll.current.y };
        const x = Math.min(origin.x, active.point.x), y = Math.min(origin.y, active.point.y), width = Math.abs(active.point.x - origin.x), height = Math.abs(active.point.y - origin.y);
        context.fillRect(x, y, width, height); context.strokeRect(x + .5, y + .5, width, height);
      }
    };
    const drawOverlays = (marquee = true) => {
      const rows=active?.rows;
      if (rows) {
        const y1=Math.max(RULER,RULER+(127-Math.max(rows.from,rows.to))*ROW-scroll.current.y);
        const y2=Math.min(noteBottom,RULER+(128-Math.min(rows.from,rows.to))*ROW-scroll.current.y);
        if (y2>y1) {
          context.fillStyle=colors['accent-soft']; context.fillRect(0,y1,w,y2-y1);
          context.fillStyle=colors['accent']; context.fillRect(0,y1,4,y2-y1);
        }
      }
      if (marquee && active?.kind === 'select') {
        context.save();
        context.beginPath();
        context.rect(keyboardWidth(), RULER, w - keyboardWidth(), noteBottom - RULER); context.clip();
        drawMarquee();
        context.restore();
      }
      if (p.playhead >= 0) {
        const x = keyboardWidth() + p.playhead * scale() - scroll.current.x;
        if (x >= keyboardWidth() && x < w) { context.strokeStyle = colors['fg-primary']; context.beginPath(); context.moveTo(x + .5, 0); context.lineTo(x + .5, h); context.stroke(); context.fillStyle = colors['fg-primary']; context.beginPath(); context.moveTo(x - 4, 0); context.lineTo(x + 4, 0); context.lineTo(x, 7); context.fill(); }
      }
    };
    // A time cursor or rubber band does not change the notes. Skip this
    // path during edits, feedback and agent previews; they may animate.
    let capture = false;
    if (dense && element.width && element.height && element.width * element.height <= 8_388_608
        && (!active || active.kind === 'select' || active.kind === 'seek' || active.kind === 'rows')
        && !external && !pendingLocalFeedback.current && !p.agentVisual && !agentFeedback.current
        && !deletion.current.size && !drawFeedback.current.size && !pasteFeedback.current) {
      const key = [p.multi,p.viewKey,p.selected.size ? p.selected : null,active?.kind === 'select' && !!p.selected.size,
        p.instruments,p.meter,p.origin,p.snap,p.ppq,p.zoom,ROW,dpr,w,h,scroll.current.x,scroll.current.y,colors];
      const previous = backing.current;
      const same = previous && key.every((v,i) => v === previous.key[i]);
      if (same && previous.ready && previous.surface) {
        context.save(); context.resetTransform(); context.drawImage(previous.surface,0,0); context.restore();
        drawOverlays();
        return;
      }
      // On a continuously changing viewport never copy frames to an unused cache.
      capture = !!same || active?.kind === 'select' || active?.kind === 'rows';
      backing.current = {key, surface:previous?.surface, ready:false};
    } else backing.current = undefined;
    context.fillStyle = colors['bg-canvas']; context.fillRect(0, 0, w, h);
    const geometry = { left: keyboardWidth(), right: w, top: RULER, bottom: noteBottom,
      x: (tick: number) => pianoGridX(tick, scroll.current.x, p.ppq, p.zoom, keyboardWidth()), rect: rectFor,
      visibleTicks: { start: rawTick(keyboardWidth()), end: rawTick(w) } };
    const visual = p.agentVisual;
    if (visual) {
      const entry = visual.entry, key = p.viewKey ?? `${p.pattern.id}:${p.track.id}:${p.region?.id ?? ''}`;
      if (agentFeedback.current?.entry !== entry || agentFeedback.current.key !== key) {
        stopAgentFeedback();
        agentFeedback.current = { entry, key, start: now, plan: planPianoAgentActivity(entry, p.pattern.id, p.track.id, p.pattern.length, p.region, p.meter, p.tempo) };
      }
    } else if (agentFeedback.current) {
      stopAgentFeedback();
      agentFeedback.current = undefined;
    }
    const started = agentFeedback.current?.start ?? now;
    const agent = active ? undefined : agentFeedback.current?.plan;
    const agentFrame = agent && visual ? pianoAgentFrame(agent, now - started, visual.motion, reducedMotion.current) : undefined;
    if (agent && agentFrame?.active && visual) {
      if (agentFrame.animate) {
        if (agentExpiry.current !== undefined) { clearTimeout(agentExpiry.current); agentExpiry.current = undefined; }
        if (!agentAnimation.current) agentAnimation.current = requestAnimationFrame(() => { agentAnimation.current = 0; drawRef.current(); });
      } else if (agentExpiry.current === undefined) {
        cancelAnimationFrame(agentAnimation.current); agentAnimation.current = 0;
        agentExpiry.current = setTimeout(() => {
          agentExpiry.current = undefined;
          drawRef.current();
        }, Math.max(1, pianoAgentDuration(agent, visual.motion, reducedMotion.current) - (now - started)));
      }
    } else stopAgentFeedback();
    const animatedIds = agent && agentFrame?.active && !agent.preview ? agent.changes : undefined;
    const animatedNotes = animatedIds?.size && agent ? new Map(noteIndex().forIds(agent.ids).map(note => [note.id, note])) : undefined;
    if (element.dataset) {
      element.dataset.agentActivity = agentFrame?.active ? agent?.preview ? 'preview' : agent?.ranges.length ? 'scan' : 'edit' : 'idle';
      element.dataset.agentActivityCount = String(agentFrame?.active ? agent?.count ?? 0 : 0);
      element.dataset.agentActivityProgress = String(agentFrame?.move ?? 1);
    }
    context.save(); context.beginPath(); context.rect(keyboardWidth(), RULER, w - keyboardWidth(), noteBottom - RULER); context.clip();
    for (let row = Math.max(0, Math.floor(scroll.current.y / ROW)); row <= Math.min(127, Math.ceil((scroll.current.y + noteBottom) / ROW)); row++) {
      const midi = 127 - row, y = RULER + row * ROW - scroll.current.y;
      context.fillStyle = p.drumRows ? (p.drumRows.some(row => row.midi === midi && row.mapped) ? colors['accent-soft'] : colors['bg-well']) : black(midi) ? colors['bg-well'] : colors['bg-canvas']; context.fillRect(keyboardWidth(), y, w - keyboardWidth(), ROW);
      const range = p.drumRows ? rowLabels.get(midi)?.range ?? 'unmapped' : inNoteBlockRange(midi, rootMidi) ? 'in' : 'out';
      if (range !== 'in') { context.fillStyle = range === 'mixed' ? `color-mix(in srgb, ${colors['bg-canvas']} 25%, transparent)` : `color-mix(in srgb, ${colors['bg-canvas']} 48%, transparent)`; context.fillRect(keyboardWidth(), y, w - keyboardWidth(), ROW); }
      context.strokeStyle = midi % 12 === 0 ? colors['border-strong'] : colors['border-subtle']; context.beginPath(); context.moveTo(keyboardWidth(), y + ROW); context.lineTo(w, y + ROW); context.stroke();
    }
    const grid = p.meter.grid(p.origin + scroll.current.x / scale(), p.origin + (scroll.current.x + w - keyboardWidth()) / scale(), scale(), p.snap ? p.ppq * 4 / p.snap : p.ppq / 4);
    for (const mark of grid) {
      const x = keyboardWidth() + (mark.tick - p.origin) * scale() - scroll.current.x;
      context.strokeStyle = mark.kind === 'bar' ? colors['border-strong'] : mark.kind === 'beat' ? colors['border-subtle'] : colors['border-subtle'];
      context.beginPath(); context.moveTo(x + 0.5, RULER); context.lineTo(x + 0.5, noteBottom); context.stroke();
    }
    const playingRegion = previewRegion(), ranges = regionSourceRanges(p.pattern.length, playingRegion);
    let previousEnd = keyboardWidth();
    for (const range of ranges) {
      const left = keyboardWidth() + range.start * scale() - scroll.current.x, right = keyboardWidth() + range.end * scale() - scroll.current.x;
      context.fillStyle = `color-mix(in srgb, ${colors['bg-canvas']} 22%, transparent)`; context.fillRect(previousEnd, RULER, Math.max(0, left - previousEnd), noteBottom - RULER);
      context.fillStyle = colors['glass-control']; context.fillRect(left, RULER, right - left, noteBottom - RULER);
      previousEnd = Math.max(previousEnd, right);
    }
    context.fillStyle = `color-mix(in srgb, ${colors['bg-canvas']} 22%, transparent)`; context.fillRect(previousEnd, RULER, Math.max(0, w - previousEnd), noteBottom - RULER);
    if (p.multi) {
      context.save();
      for (const source of p.multi.sources) {
        const left = keyboardWidth() + source.region.start * scale() - scroll.current.x;
        const right = left + source.region.length * scale();
        if (right < keyboardWidth() || left > w) continue;
        context.fillStyle = source.color;
        if (source === p.multi.primary) {
          context.globalAlpha = .065;
          context.fillRect(left, RULER, right-left, noteBottom-RULER);
        }
        context.globalAlpha = source === p.multi.primary ? .72 : .35;
        context.fillRect(left, RULER, 1, noteBottom-RULER);
      }
      context.restore();
    }
    if (agent && agentFrame) paintPianoAgentUnderlay(context, agent, agentFrame, geometry);
    const query = queryFor(keyboardWidth(), RULER, w, noteBottom);
    const previousFrame = feedbackFrame.current;
    const index = noteIndex();
    if (previousFrame?.index !== index || previousFrame.selected !== p.selected) feedbackFrame.current = { index, selected: p.selected };
    if (feedbackSource.current !== p.pattern.notes) {
      const pending = pendingLocalFeedback.current;
      const action = external && external.notes === p.pattern.notes && external.viewKey === p.viewKey ? external.action
        : pending?.notes === feedbackSource.current ? pending.action : undefined;
      if (!action || reducedMotion.current) clearEditFeedback();
      else if (action.kind === 'draw') {
        if (index.forIds(new Set([action.id])).length) {
          if (drawFeedback.current.size >= 256) drawFeedback.current.delete(drawFeedback.current.keys().next().value!);
          drawFeedback.current.set(action.id, now + PIANO_DRAW_FEEDBACK_MS);
        }
      } else if (action.kind === 'paste') {
        pasteFeedback.current = { bounds: action.bounds, until: now + PIANO_PASTE_FEEDBACK_MS };
      } else if (previousFrame?.index.notes === feedbackSource.current) {
        const candidates = deletionFeedbackCandidates(previousFrame.index.query(query).filter(note => action.ids.has(note.id) && !erasePreviewed.current.has(note.id)), previousFrame.selected, p.track.color);
        const retained = new Set(index.forIds(new Set(candidates.map(item => item.note.id))).map(note => note.id));
        deletion.current.enqueue(candidates.filter(item => !retained.has(item.note.id)), now, false);
        for (const note of index.forIds(erasePreviewed.current)) deletion.current.remove(new Set([note.id]));
      }
      pendingLocalFeedback.current = null;
      erasePreviewed.current.clear();
      feedbackSource.current = p.pattern.notes;
    }
    if (active?.kind === 'erase' && !reducedMotion.current) {
      const erased = index.query(query).filter(note => active.ids.has(note.id) && !erasePreviewed.current.has(note.id)).slice(0,256).map(note => ({note,color:p.selected.has(note.id)?colors['accent']:p.track.color}));
      deletion.current.enqueue(erased,now,reducedMotion.current);
      for (const item of erased) erasePreviewed.current.add(item.note.id);
    }
    for (const [id, until] of drawFeedback.current) if (now >= until) drawFeedback.current.delete(id);
    if (pasteFeedback.current && now >= pasteFeedback.current.until) pasteFeedback.current = null;
    const ghostFrames = deletion.current.frame(now);
    if (element.dataset) {
      element.dataset.deletionFeedbackCount = String(ghostFrames.length);
      element.dataset.deletionFeedbackProgress = String(ghostFrames.length ? Math.max(...ghostFrames.map(ghost=>ghost.progress)) : 1);
      element.dataset.deletionFeedbackActive = String(ghostFrames.length > 0);
      element.dataset.drawFeedbackCount = String(drawFeedback.current.size);
      element.dataset.pasteFeedbackActive = String(!!pasteFeedback.current);
      element.dataset.copyPreviewCount = String(active?.copyIds?.size ?? 0);
    }
    // Ghosts precede live notes, so immediate redraw at the same position wins.
    for (const ghost of ghostFrames) {
      const rect=rectFor(ghost.note), width=Math.max(1,(rect.width-2)*ghost.scale), height=Math.max(.5,rect.height*ghost.scale);
      context.globalAlpha=ghost.opacity; context.fillStyle=ghost.color; context.beginPath();
      context.roundRect(rect.x+1+(rect.width-2-width)/2,rect.y+1+(rect.height-height)/2,width,height,parseFloat(colors['radius-note'])); context.fill();
    }
    context.globalAlpha=1;
    const preview = active && active.kind !== 'rows' ? { ...active, kind:active.kind, addedPreview: placedNote(active) } : null;
    const drawNotes = (lane: 'body' | 'velocity') => {
      const notes = previewPianoNotes(index, active?.selection, preview, query, lane);
      if (!animatedNotes || !agentFrame || agentFrame.move >= 1) return notes;
      const visible = new Set(notes.map(note => note.id));
      return [...notes, ...[...animatedNotes.values()].filter(note => !visible.has(note.id))];
    };
    const radius = parseFloat(colors['radius-note']);
    const roots = dense ? new Map((p.instruments ?? INSTRUMENTS).map(i => [i.id,i.rootMidi])) : undefined;
    for (const source of drawNotes('body')) {
      const change = animatedIds?.get(source.id);
      const note = pianoAgentNote(source, change, agentFrame?.move ?? 1);
      const r = rectFor(note); if (r.x + r.width < keyboardWidth() || r.x > w || r.y + ROW < RULER || r.y > noteBottom) continue;
      const selected = active?.kind !== 'select' && (active?.copyIds ? active.copiedSelection?.has(note.id) : p.selected.has(note.id));
      context.globalAlpha = (0.55 + note.velocity * 0.45) * (ranges.some(range => note.tick >= range.start && note.tick < range.end) ? 1 : .35);
      if (agentFrame?.animate && change?.after && !change.before && pianoAgentMatches(source, change.after)) context.globalAlpha *= .3 + agentFrame.move * .7;
      const owner = p.multi?.byId.get(source.id)?.source;
      if (owner?.locked) context.globalAlpha *= .36;
      if (note.muted) context.globalAlpha *= .28;
      context.fillStyle = owner?.color ?? p.track.color;
      // At overview scale avoid a separate rounded path for a four-pixel body.
      // Preserve every attack, velocity, warning, selected outline and source order.
      if (dense && !selected && r.width <= 10) context.fillRect(r.x + 1, r.y + 1, r.width - 2, r.height);
      else {
        context.beginPath();
        context.roundRect(r.x + 1, r.y + 1, r.width - 2, r.height, radius);
        context.fill();
      }
      context.globalAlpha = 1;
      if (selected) {
        context.strokeStyle = colors['accent'];
        context.lineWidth = 1.5;
        context.stroke();
        context.lineWidth = 1;
      }
      if (r.width > 21 && ROW >= 12) { context.fillStyle = colors['accent-fg']; context.font = '10px "Segoe UI", sans-serif'; const midi = Math.round(note.midi); context.fillText((note.muted ? 'M · ' : '') + (p.drumRows ? rowLabels.get(midi)?.mappingName ?? '未映射' : noteName(midi)), r.x + 5, r.y + 12, Math.max(1,r.width-10)); }
      if (note.muted && r.width > 4 && ROW >= 4) {
        context.fillStyle=colors['fg-secondary'];
        context.fillRect(r.x+2, r.y+Math.floor(r.height/2), r.width-4, 1);
      }
      if (r.width > 12 && ROW >= 6) { context.fillStyle = colors['bg-well']; context.fillRect(r.x + r.width - 4, r.y + 3, 1, Math.min(10, ROW - 4)); }
      const instrumentId = note.instrumentId ?? owner?.track.instrumentId ?? p.track.instrumentId;
      if (!p.drumRows && !inNoteBlockRange(note.midi + note.detune / 100, (roots ? roots.get(instrumentId) : (p.instruments ?? INSTRUMENTS).find(i => i.id === instrumentId)?.rootMidi) ?? 66)) { context.fillStyle = colors['state-warning']; context.fillRect(r.x + 1, r.y + 1, Math.min(r.width - 2, 12), 2); }
      const until = drawFeedback.current.get(note.id);
      if (until !== undefined) {
        context.fillStyle = colors['accent'];
        context.globalAlpha = .7 * (until - now) / PIANO_DRAW_FEEDBACK_MS;
        context.fillRect(r.x + 2, r.y + 1, r.width - 4, 1);
        context.globalAlpha = 1;
      }
      const gamePoint = !active && gameNotes.get(source.id);
      if (gamePoint && gamePoint.notesAtGameTick > 1 && gamePoint.midi === source.midi && gamePoint.localTick === source.tick) {
        const collision = gamePoint.distinctOnsetsAtGameTick > 1;
        context.strokeStyle = collision ? colors['state-warning'] : colors['fg-secondary'];
        context.globalAlpha = collision ? .94 : .65;
        context.strokeRect(r.x + 1.5, r.y + 1.5, Math.max(1, r.width - 3), Math.max(1, r.height - 1));
        context.fillStyle = context.strokeStyle;
        context.fillRect(r.x + 1, r.y + 1, Math.min(3, r.width - 2), r.height);
        context.globalAlpha = 1;
      }
    }
    if (agent && agentFrame) paintPianoAgentNotes(context, agent, agentFrame, geometry, animatedNotes ?? new Map());
    if (pasteFeedback.current) {
      const { bounds, until } = pasteFeedback.current;
      const xAt = (tick: number) => keyboardWidth() + tick * scale() - scroll.current.x;
      const left = xAt(bounds.start) - 2;
      const right = Math.max(xAt(bounds.end), xAt(bounds.lastOnset) + 6) + 2;
      const top = RULER + (127 - bounds.high) * ROW - scroll.current.y - 1;
      const bottom = RULER + (127 - bounds.low) * ROW - scroll.current.y + Math.max(1, ROW - 2) + 3;
      context.strokeStyle = colors['accent'];
      context.globalAlpha = (until - now) / PIANO_PASTE_FEEDBACK_MS;
      context.strokeRect(left + .5, top + .5, right - left, bottom - top);
      context.globalAlpha = 1;
    }
    animateFeedback();
    if (!capture) drawMarquee();
    if (active?.copyIds) { context.fillStyle = colors['accent']; context.font = '11px "Segoe UI", sans-serif'; context.fillText(`复制 ${active.copyIds.size} 个音符 · Esc 取消`, keyboardWidth() + 12, noteBottom - 10); }
    context.strokeStyle = colors['fg-muted']; context.lineWidth = 1;
    for (const range of ranges) {
      const left = keyboardWidth() + range.start * scale() - scroll.current.x, right = keyboardWidth() + range.end * scale() - scroll.current.x;
      context.strokeRect(left + .5, RULER + 1.5, right - left - 1, noteBottom - RULER - 3);
    }
    const sourceEndX = keyboardWidth() + p.pattern.length * scale() - scroll.current.x;
    context.strokeStyle = colors['fg-secondary']; context.setLineDash([4, 4]); context.beginPath(); context.moveTo(sourceEndX + .5, RULER); context.lineTo(sourceEndX + .5, noteBottom); context.stroke(); context.setLineDash([]);
    context.restore();
    context.fillStyle = colors['bg-well']; context.fillRect(0, 0, w, RULER);
    context.font = '10px "Segoe UI", sans-serif';
    let previousLabelEnd = -Infinity;
    for (const mark of grid) {
      const x = keyboardWidth() + (mark.tick - p.origin) * scale() - scroll.current.x;
      if (x < keyboardWidth() || !mark.label) continue;
      context.strokeStyle = mark.kind === 'bar' ? colors['border-strong'] : colors['border-subtle']; context.beginPath(); context.moveTo(x + .5, 0); context.lineTo(x + .5, RULER); context.stroke();
      const label = mark.signature ? `${mark.label} · ${mark.signature}` : mark.label;
      if (x + 6 < previousLabelEnd) continue;
      context.fillStyle = mark.kind === 'bar' ? colors['fg-primary'] : colors['fg-muted']; context.fillText(label, x + 6, 17); previousLabelEnd = x + 14 + context.measureText(label).width;
    }
    context.save(); context.beginPath(); context.rect(keyboardWidth(), TIMELINE, w - keyboardWidth(), RULER - TIMELINE); context.clip();
    context.fillStyle = colors['bg-canvas']; context.fillRect(keyboardWidth(), TIMELINE, w - keyboardWidth(), RULER - TIMELINE);
    if (p.multi) {
      const primary = p.multi.primary;
      const top = TIMELINE + 2, height = RULER - top - 2;
      for (const source of [...p.multi.sources.filter(s => s !== primary), primary]) {
        const left = keyboardWidth() + source.region.start * scale() - scroll.current.x;
        const right = left + source.region.length * scale();
        if (right < keyboardWidth() || left > w) continue;
        context.fillStyle = source.color;
        context.globalAlpha = source === primary ? .55 : .2;
        context.fillRect(left, top, right-left, height);
        context.globalAlpha = 1;
        context.fillRect(left, top, 2, height);
        if (source !== primary) continue;
        const x = Math.max(left, keyboardWidth()) + 6;
        if (right-x > 32) {
          context.fillStyle = colors['fg-primary']; context.font = '10px "Segoe UI",sans-serif';
          context.fillText((source.locked?'锁定 · ':'写入 · ')+source.track.name+'  '+p.meter.format(source.region.start), x, RULER-4, right-x-3);
        }
      }
    } else {
    const playback = playbackBounds(), rangeLeft = keyboardWidth() + playback.start * scale() - scroll.current.x, rangeRight = keyboardWidth() + playback.end * scale() - scroll.current.x;
    context.fillStyle = colors['glass-active']; context.fillRect(rangeLeft, TIMELINE + 1, rangeRight - rangeLeft, RULER - TIMELINE - 2);
    context.strokeStyle = colors['fg-muted']; context.strokeRect(rangeLeft + .5, TIMELINE + 1.5, rangeRight - rangeLeft - 1, RULER - TIMELINE - 3);
    context.fillStyle = p.track.locked ? colors['fg-muted'] : colors['fg-secondary'];
    context.fillRect(rangeLeft, TIMELINE + 2, 6, RULER - TIMELINE - 4); context.fillRect(rangeRight - 6, TIMELINE + 2, 6, RULER - TIMELINE - 4);
    const ribbonLabelX = Math.max(keyboardWidth() + 10, rangeLeft + 10);
    if (rangeRight - ribbonLabelX > 94) {
      context.fillStyle = colors['fg-primary']; context.font = '10px "Segoe UI", sans-serif';
      const label = playingRegion ? `${p.meter.format(playingRegion.start)} — ${p.meter.format(playingRegion.start + playingRegion.length)}${playingRegion.loop ? ' · 循环播放范围' : ' · 播放范围'}` : '副本播放范围';
      context.fillText(label, ribbonLabelX, RULER - 4, Math.max(1, rangeRight - ribbonLabelX - 10));
    }
    }
    context.restore();
    context.fillStyle = colors['bg-well']; context.fillRect(0, RULER, keyboardWidth(), noteBottom - RULER);
    for (let row = Math.max(0, Math.floor(scroll.current.y / ROW)); row <= Math.min(127, Math.ceil((scroll.current.y + noteBottom) / ROW)); row++) {
      const midi = 127 - row, y = RULER + row * ROW - scroll.current.y; if (y < RULER - ROW || y > noteBottom) continue;
      context.save(); context.beginPath(); context.rect(0, RULER, keyboardWidth(), noteBottom - RULER); context.clip();
      if (p.drumRows) {
        const row = rowLabels.get(midi), mapped = row?.mapped ?? false;
        context.fillStyle = mapped ? colors['accent-soft'] : colors['bg-well']; context.fillRect(0,y,keyboardWidth()-1,Math.max(.5,ROW-1));
        if (mapped) { context.fillStyle = colors['accent']; context.fillRect(0,y,3,Math.max(.5,ROW-1)); }
      } else {
        context.fillStyle = black(midi) ? colors['glass-active'] : colors['fg-secondary']; context.fillRect(0, y, black(midi) ? 38 : keyboardWidth() - 1, Math.max(.5, ROW - 1));
        context.fillStyle = black(midi) ? colors['fg-secondary'] : colors['accent-fg']; context.font = '9px "Segoe UI", sans-serif'; if (ROW >= 12 && (midi % 12 === 0 || black(midi)) || ROW >= 1 && midi % 12 === 0) context.fillText(noteName(midi), black(midi) ? 5 : 34, y + Math.min(12, ROW));
      }
      context.restore();
    }
    context.fillStyle = colors['bg-well']; context.fillRect(0, noteBottom, w, velocityLane);
    context.strokeStyle = colors['border-strong']; context.beginPath(); context.moveTo(0, noteBottom + .5); context.lineTo(w, noteBottom + .5); context.stroke();
    context.fillStyle = colors['fg-muted']; context.font = '10px "Segoe UI", sans-serif'; context.fillText('力度', 14, noteBottom + 20);
    for (const source of drawNotes('velocity')) {
      const note = pianoAgentNote(source, animatedIds?.get(source.id), agentFrame?.move ?? 1);
      const x = pianoGridX(note.tick, scroll.current.x, current.current.ppq, current.current.zoom, keyboardWidth()); if (x < keyboardWidth() || x > w) continue;
      const selected = active?.copyIds ? active.copiedSelection?.has(note.id) : p.selected.has(note.id);
      const color = p.multi?.byId.get(source.id)?.source.color ?? p.track.color;
      const y = h - 10 - note.velocity * (velocityLane - 22);
      if (dense) {
        context.fillStyle = color;
        context.fillRect(x + (selected ? .5 : 1), y, selected ? 3 : 2, h - 8 - y);
      } else {
        context.strokeStyle = color; context.lineWidth = selected ? 3 : 2;
        context.beginPath(); context.moveTo(x + 2, h - 8); context.lineTo(x + 2, y); context.stroke();
        context.fillStyle = context.strokeStyle;
      }
      context.fillRect(x, y - 1, 4, 3);
    }
    context.lineWidth = 1;
    if (capture && backing.current) {
      const state = backing.current;
      const surface = state.surface ??= document.createElement('canvas');
      if (surface.width !== element.width || surface.height !== element.height) {
        surface.width = element.width; surface.height = element.height;
      }
      const buffer = surface.getContext('2d');
      if (buffer) {
        buffer.clearRect(0,0,surface.width,surface.height);
        buffer.drawImage(element,0,0); state.ready = true;
      }
    }
    drawOverlays(capture);
  };
  useLayoutEffect(() => {
    const observer = new ResizeObserver(entries => { size.current = { width: entries[0].contentRect.width, height: entries[0].contentRect.height }; navigation.current.measured = true; syncNavigation.current(); setScroll(scroll.current.x, scroll.current.y); publishViewport(); drawRef.current(); });
    if (container.current) observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = canvas.current; if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      // Canvas navigation owns this gesture, including at the scroll limits.
      event.preventDefault(); event.stopPropagation();
      const p = current.current;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
        if (event.deltaY !== 0) resizeRows(rowHeight.current * (event.deltaY < 0 ? 1.1 : .9), event.clientY - element.getBoundingClientRect().top - RULER);
      }
      else if (event.ctrlKey || event.metaKey) {
        cancelDrag();
        const zoom = clampPianoZoom(p.zoom * (event.deltaY < 0 ? 1.1 : .9));
        if (zoom === p.zoom) { pendingView.current = null; return; }
        const anchor = clamp(event.clientX - element.getBoundingClientRect().left - keyboardWidth(), 0, viewportWidth());
        pendingView.current = { x: (scroll.current.x + anchor) * zoom / p.zoom - anchor, y: scroll.current.y, zoom };
        p.onZoom(zoom);
      }
      else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) setScroll(scroll.current.x + (event.deltaX || event.deltaY), scroll.current.y);
      else setScroll(scroll.current.x, scroll.current.y + event.deltaY);
      drawRef.current();
    };
    // React's delegated wheel listener is passive and cannot cancel native scrolling.
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, []);
  useLayoutEffect(() => { drawRef.current(); });
  useLayoutEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const update = () => { reducedMotion.current = media?.matches ?? true; if (reducedMotion.current) clearEditFeedback(); drawRef.current(); };
    update(); media?.addEventListener?.('change',update);
    return () => { media?.removeEventListener?.('change',update); clearEditFeedback(); };
  }, []);
  useLayoutEffect(() => { if (drag.current && !validDrag(drag.current)) cancelDrag(false); }, [props.pattern.id, props.pattern.notes, props.region, props.track.id, props.track.locked, props.gestureOwner]);
  useLayoutEffect(() => { syncNavigation.current(); }, [props.viewKey, props.pattern.id, props.region?.id, props.track.id, props.viewRequest?.id]);
  useLayoutEffect(() => {
    cancelDrag(false); navigation.current.key = undefined; syncNavigation.current();
    setScroll(scroll.current.x, scroll.current.y); drawRef.current();
  }, [!!props.drumRows]);
  useLayoutEffect(() => {
    const pending = pendingView.current;
    if (pending && pending.zoom === props.zoom) { pendingView.current = null; setScroll(pending.x, pending.y); }
    else if (!pending && previousZoom.current !== props.zoom) {
      const center = viewportWidth() / 2; setScroll((scroll.current.x + center) * props.zoom / previousZoom.current - center, scroll.current.y);
    }
    previousZoom.current = props.zoom; publishViewport(); drawRef.current();
  }, [props.zoom]);
  useLayoutEffect(() => {
    if (props.rowHeight !== undefined && props.rowHeight !== rowHeight.current) resizeRows(props.rowHeight);
  }, [props.rowHeight]);
  useEffect(() => { setScroll(scroll.current.x, scroll.current.y); }, [props.pattern.length, props.region?.length, props.region?.offset]);
  useEffect(() => { const blur = () => cancelDrag(); window.addEventListener('blur', blur); return () => window.removeEventListener('blur', blur); }, []);
  useEffect(() => () => cancelAnimationFrame(animation.current), []);
  useEffect(() => stopAgentFeedback, []);
  const contextCurrent = (menu: NoteContextMenu) => {
    const p = current.current;
    return p.pattern.id === menu.patternId && p.pattern.notes === menu.notes && p.track.id === menu.trackId && p.region === menu.region
      && p.gestureOwner === menu.owner && (!p.getGestureOwner || p.getGestureOwner() === menu.owner);
  };
  const closeContextMenu = () => { setContextMenu(null); canvas.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('pointerdown', close); window.addEventListener('blur', close);
    const frame = requestAnimationFrame(() => menuElement.current?.querySelector?.<HTMLElement>('button:not(:disabled)')?.focus());
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('blur', close); cancelAnimationFrame(frame); };
  }, [contextMenu]);
  useEffect(() => { if (contextMenu && !contextCurrent(contextMenu)) setContextMenu(null); }, [props.pattern.id, props.pattern.notes, props.track.id, props.region, props.gestureOwner, contextMenu]);
  const openContextMenu = (event: React.MouseEvent<HTMLCanvasElement>, keyboard = false) => {
    event.preventDefault();
    if (current.current.preset !== 'logic') return;
    event.stopPropagation(); cancelDrag();
    let ready = false;
    flushSync(() => { if (current.current.onPrepareGesture?.() === false) return; current.current.onFocus(); ready = true; });
    if (!ready) return;
    // The keyboard anchor is only a placement hint. Hit-testing it again
    // would retarget overlapping notes, possibly in an entirely different clip.
    const p = current.current, point = position(event), note = !keyboard && point.x >= keyboardWidth() && point.y >= RULER && point.y < size.current.height - velocityHeight() ? hit(point.x, point.y) : undefined;
    const ids = note ? p.selected.has(note.id) ? new Set(p.selected) : new Set([note.id]) : new Set(p.selected);
    if (note) p.onSelect(ids);
    setContextMenu({ x: Math.max(4, Math.min(event.clientX, (window.innerWidth || 10000) - 210)), y: Math.max(4, Math.min(event.clientY, (window.innerHeight || 10000) - (p.onMuteNotes ? 181 : 145))), ids, notes: p.pattern.notes, patternId: p.pattern.id, trackId: p.track.id, region: p.region, owner: p.gestureOwner });
  };
  const contextEdit = (action: 'delete' | 'duplicate' | 'select-all' | 'mute') => {
    const menu = contextMenu, p = current.current; if (!menu || !contextCurrent(menu)) { closeContextMenu(); return; }
    if (action === 'select-all') { p.onSelect(new Set(p.pattern.notes.map(note => note.id))); closeContextMenu(); return; }
    if (p.track.locked || !menu.ids.size) return;
    if (action === 'mute') { p.onMuteNotes?.(menu.ids);closeContextMenu();return; }
    if (action === 'delete') { if (editWithFeedback(p, '删除音符', notes => notes.filter(note => !menu.ids.has(note.id)), { kind: 'delete', ids: menu.ids })) p.onSelect(new Set()); }
    else {
      const source = menu.notes.filter(note => menu.ids.has(note.id));
      if (!source.length) { closeContextMenu(); return; }
      const start = source.reduce((value, note) => Math.min(value, note.tick), Infinity), end = source.reduce((value, note) => Math.max(value, note.tick + note.duration), 0);
      const added = source.map(note => ({ ...note, id: newNote(0, 0).id, tick: note.tick + Math.max(1, end - start), midiSource: undefined }));
      if (p.onEdit('独立复制音符', notes => [...notes, ...added]) !== false) p.onSelect(new Set(added.map(note => note.id)));
    }
    closeContextMenu();
  };
  const keyboardContextMenu = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (current.current.preset !== 'logic' || event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return false;
    const selected = current.current.pattern.notes.find(note => current.current.selected.has(note.id));
    const note = selected ? rectFor(selected) : undefined, bounds = canvas.current!.getBoundingClientRect();
    const x = note ? clamp(note.x + 4, keyboardWidth() + 4, size.current.width - 4) : keyboardWidth() + 20;
    const y = note ? clamp(note.y + 4, RULER + 4, size.current.height - velocityHeight() - 4) : RULER + 20;
    openContextMenu({ clientX: bounds.left + x, clientY: bounds.top + y, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() } as React.MouseEvent<HTMLCanvasElement>, true);
    return true;
  };
  const seekAt = (active: Drag) => {
    const p = current.current;
    const tick = Math.max(0, p.meter.snap(p.origin + toTick(active.point.x), step()));
    if (tick === active.seekTick) return;
    active.seekTick = tick;
    p.onSeek(tick);
  };
  const updateDrag = (active: Drag, point: { x: number; y: number }) => {
    active.point = point;
    if (Math.abs(point.x - active.origin.x) >= 2 || Math.abs(point.y - active.origin.y) >= 2) active.moved = true;
    if (active.rows) {
      active.rows.to=toPitch(clamp(point.y,RULER,size.current.height-velocityHeight()-.01));
      return;
    }
    if (active.kind === 'seek') { seekAt(active); return; }
    if (active.kind === 'pan') { setScroll(active.scroll.x + active.origin.x - point.x, active.scroll.y + active.origin.y - point.y); return; }
    if (active.kind === 'erase') {
      const contentPoint = { x: point.x + scroll.current.x, y: point.y + scroll.current.y };
      const previous = active.erasePoint ?? contentPoint;
      const from = { x: previous.x - scroll.current.x, y: previous.y - scroll.current.y };
      for (const note of notesAlongStroke(noteIndex().query(queryFor(from.x, from.y, point.x, point.y)), from, point, rectFor,
        { x: keyboardWidth(), y: RULER, width: viewportWidth(), height: viewportHeight() }, active.ids)) active.ids.add(note.id);
      active.erasePoint = contentPoint;
      return;
    }
    const dx = point.x - active.origin.x + scroll.current.x - active.scroll.x;
    const dy = active.origin.y - point.y + active.scroll.y - scroll.current.y;
    if ((active.kind === 'trim-start' || active.kind === 'trim-end') && active.region) {
      if (Math.abs(dx) < 2) { active.deltaTick = 0; active.patch = undefined; return; }
      const edge = active.kind === 'trim-start' ? 'start' : 'end';
      const target = current.current.meter.snap(active.anchorTick + dx / scale(), step());
      const plan = planRegionTrim(active.region, current.current.pattern.length, edge, target);
      active.patch = plan.region;
      active.deltaTick = edge === 'start' ? plan.region.start - active.region.start : plan.region.length - active.region.length;
      return;
    }
    const delta = Math.abs(dx) < 2 ? 0 : snap(active.anchorTick + dx / scale()) - active.anchorTick;
    const selected = active.selection;
    const movement = selected?.notes.length ? { tick: Math.max(delta, -selected.minTick), pitch: clamp(Math.round(dy / rowHeight.current), -selected.lowPitch, 127 - selected.highPitch) } : { tick: 0, pitch: 0 };
    const previousPitch = active.deltaPitch;
    active.deltaTick = active.kind === 'resize' ? delta : movement.tick;
    active.deltaPitch = movement.pitch;
    if (movement.pitch !== previousPitch && (active.kind === 'move' || active.kind === 'draw' && current.current.preset === 'fl')) {
      const note = active.added ?? selected?.notes[0];
      if (note) current.current.onAudition(note.midi + movement.pitch, { ...note, midi: note.midi + movement.pitch });
    }
    if (active.kind === 'velocity') active.value = active.velocityMode === 'relative'
      ? active.velocityBounds ? constrainVelocityDelta(active.velocityBounds, (active.origin.y - point.y) / (velocityHeight() - 22)) : 0
      : clamp((size.current.height - 10 - point.y) / (velocityHeight() - 22), 0, 1);
  };
  const autoScroll = () => {
    animation.current = 0;
    const active = drag.current;
    if (active && !validDrag(active)) { cancelDrag(false); return; }
    if (!active || active.kind === 'pan' || active.kind === 'velocity') return;
    if (!active.moved && active.kind !== 'seek') { animation.current = requestAnimationFrame(autoScroll); return; }
    const { width, height } = size.current, point = active.point;
    const edge = (value: number, start: number, end: number) => value < start + 24 ? -Math.min(18, (start + 24 - value) * .45) : value > end - 24 ? Math.min(18, (value - end + 24) * .45) : 0;
    const dx = active.rows ? 0 : edge(point.x, keyboardWidth(), width);
    const vertical = active.kind!=='seek' && !active.kind.startsWith('trim-') &&
      (!active.rows || Math.abs(point.y-active.origin.y)>=2);
    const dy = vertical ? edge(point.y, RULER, height - velocityHeight()) : 0;
    if (setScroll(scroll.current.x + dx, scroll.current.y + dy)) { updateDrag(active, point); drawRef.current(); }
    animation.current = requestAnimationFrame(autoScroll);
  };
  const beginDrag = (active: Drag) => {
    if (!validDrag(active)) return false;
    if (active.kind === 'erase') active.erasePoint = { x: active.point.x + scroll.current.x, y: active.point.y + scroll.current.y };
    if (active.kind === 'move' || active.kind === 'resize' || active.kind === 'velocity' || active.kind === 'draw') active.selection = new PianoNoteIndex(active.added ? [active.added] : noteIndex().forIds(active.ids));
    if (active.kind === 'velocity') {
      active.velocityBounds = velocityBounds(active.selection!.notes);
      active.velocityMode = active.selection!.notes.length > 1 ? 'relative' : 'absolute';
      if (active.velocityMode === 'relative') active.value = 0;
    }
    drag.current = active; canvas.current?.setPointerCapture(active.pointerId);
    if (drag.current !== active) return false;
    if (!validDrag(active)) { cancelDrag(false); return false; }
    if (!animation.current) animation.current = requestAnimationFrame(autoScroll);
    return true;
  };
  // Record the hits *before* either click commits a draw. Looking only at
  // the final hit would mistake a newly drawn note for a navigation gesture.
  const toggleSource = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const p = current.current;
    const { first, second } = sourceClicks.current;
    sourceClicks.current = {};
    if (!first || !second || first.id !== second.id || first.pattern !== second.pattern ||
        p.pattern !== second.pattern || !p.multi || !p.onToggleSource || drag.current ||
        event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (second.id ? !p.isolated : p.isolated && p.tool === 'select') {
      event.preventDefault(); event.stopPropagation();
      p.onToggleSource(second.id);
    }
  };
  const pointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const first = sourceClicks.current.second;
    sourceClicks.current = {};
    if (drag.current || ![0, 1, 2].includes(e.button)) return;
    const before = current.current;
    if (before.getGestureOwner && before.getGestureOwner() !== before.gestureOwner) return;
    e.preventDefault();
    let prepared = false;
    // A numeric blur may commit a new immutable note array. Finish that React
    // event boundary before choosing notes, geometry or the gesture owner.
    flushSync(() => {
      if (current.current.onPrepareGesture?.() === false) return;
      e.currentTarget.focus({ preventScroll: true }); current.current.onFocus(); prepared = true;
    });
    const p = current.current;
    if (!prepared || drag.current || canvas.current !== e.currentTarget || p.getGestureOwner && p.getGestureOwner() !== p.gestureOwner
      || p.viewKey !== before.viewKey || p.pattern.id !== before.pattern.id || p.track.id !== before.track.id || p.region?.id !== before.region?.id) return;
    const point = position(e);
    if (e.button === 2 && p.preset === 'logic') return;
    setContextMenu(null);
    const notes = p.pattern.notes;
    const common = { origin: point, point, scroll: { ...scroll.current }, pointerId: e.pointerId, notes, ids: new Set<string>(), anchorTick: 0, deltaTick: 0, deltaPitch: 0, value: 0,
      selectionBefore: new Set(p.selected), target: { patternId: p.pattern.id, trackId: p.track.id, region: p.region, owner: p.gestureOwner } };
    if (e.button === 1) { if (beginDrag({ ...common, kind: 'pan' })) canvas.current!.style.cursor = 'grabbing'; return; }
    if (point.x < keyboardWidth()) {
      if (e.button!==0 || point.y<RULER || point.y>=size.current.height-velocityHeight() ||
          point.y-RULER+scroll.current.y>=128*rowHeight.current) return;
      const midi=toPitch(point.y);
      if (!p.track.locked && p.onSelectRows && !p.drumRows && !e.altKey &&
          (p.preset==='logic' || e.shiftKey || e.ctrlKey || e.metaKey)) {
        if (!beginDrag({...common,kind:'rows',rows:rowIntent(p,midi,e)})) return;
        drawRef.current();
      }
      p.onAudition(midi);
      return;
    }
    if (point.y < RULER) {
      if (e.button === 0) {
        const bounds = playbackBounds(), startX = keyboardWidth() + bounds.start * scale() - scroll.current.x, endX = keyboardWidth() + bounds.end * scale() - scroll.current.x;
        const trimStart = point.y >= TIMELINE && Math.abs(point.x - startX - 3) <= 7, trimEnd = point.y >= TIMELINE && Math.abs(point.x - endX + 3) <= 7;
        if (p.region && !p.track.locked && (trimStart || trimEnd)) {
          const edge = trimStart && (!trimEnd || point.x < (startX + endX) / 2) ? 'start' : 'end';
          beginDrag({ ...common, kind: edge === 'start' ? 'trim-start' : 'trim-end', region: { ...p.region }, anchorTick: edge === 'start' ? p.region.start : p.region.start + p.region.length });
        } else {
          const seek: Drag = { ...common, kind: 'seek' };
          if (beginDrag(seek)) seekAt(seek);
        }
      }
      return;
    }
    const existing = hit(point.x, point.y);
    if (p.multi && p.onToggleSource && p.tool !== 'erase' && e.button === 0 &&
        !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && point.y < size.current.height - velocityHeight() &&
        (existing || (p.isolated && p.tool === 'select'))) {
      sourceClicks.current = { first, second:{ pattern:p.pattern, id:existing?.id } };
    }
    if (p.track.locked) return;
    if (existing && p.multi?.byId.get(existing.id)?.source.locked) { p.onAudition(existing.midi,existing); return; }
    if (point.y >= size.current.height - velocityHeight()) {
      if (e.button !== 0) return;
      const window = queryFor(point.x - 8, point.y, point.x + 8, point.y);
      const nearby = noteIndex().starts(window.start, window.end).filter(n => Math.abs(rectFor(n).x - point.x) < 8).sort((a, b) => Number(p.selected.has(b.id)) - Number(p.selected.has(a.id)))[0];
      if (!nearby || p.multi?.byId.get(nearby.id)?.source.locked) return;
      const ids = p.selected.has(nearby.id) ? new Set(p.selected) : new Set([nearby.id]); p.onSelect(ids);
      beginDrag({ ...common, kind: 'velocity', ids, value: clamp((size.current.height - 10 - point.y) / (velocityHeight() - 22), 0, 1) });
    } else if (e.button === 2) {
      beginDrag({ ...common, kind: 'erase', ids: new Set(existing ? [existing.id] : []) });
    } else if (e.ctrlKey || e.metaKey || e.shiftKey || p.tool === 'select' && !existing) {
      if (!beginDrag({ ...common, kind: 'select', ids: e.shiftKey ? new Set(p.selected) : new Set() })) return;
      if (!e.shiftKey) p.onSelect(new Set());
    } else if (p.tool === 'erase') {
      beginDrag({ ...common, kind: 'erase', ids: new Set(existing ? [existing.id] : []) });
    } else if (existing) {
      const ids = p.selected.has(existing.id) ? new Set(p.selected) : new Set([existing.id]);
      p.onSelect(ids);
      const copy = p.preset === 'logic' && e.altKey;
      const rect = rectFor(existing), resize = !copy && point.x >= rect.x + rect.width - noteResizeHandleWidth(rect.width);
      const copyIds = copy ? new Map(notes.filter(note => ids.has(note.id)).map(note => [note.id, newNote(0, 0).id])) : undefined;
      if (!beginDrag({ ...common, kind: resize ? 'resize' : 'move', anchorTick: existing.tick + (resize ? existing.duration : 0), ids, ...(copyIds ? { copyIds, copiedSelection: new Set(copyIds.values()) } : {}) })) return;
      if (copy) e.currentTarget.style.cursor = 'copy';
      p.onAudition(existing.midi, existing);
    } else {
      const added = newNote(snap(toTick(point.x)), toPitch(point.y), Math.max(1, p.ppq * 4 / p.noteLength));
      if (!beginDrag({ ...common, kind: 'draw', anchorTick: added.tick, ids: new Set([added.id]), added })) return; p.onSelect(new Set([added.id])); p.onAudition(added.midi, added);
    }
    drawRef.current();
  };
  const pointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const active = drag.current, point = position(e);
    if (!active) {
      const note = point.y >= RULER && point.y < size.current.height - velocityHeight() ? hit(point.x, point.y) : undefined;
      const rect = note && rectFor(note);
      e.currentTarget.style.cursor = point.x < keyboardWidth() ? 'pointer' : point.y < RULER ? 'ew-resize' : rect ? e.altKey && current.current.preset === 'logic' ? 'copy' : point.x >= rect.x + rect.width - noteResizeHandleWidth(rect.width) ? 'ew-resize' : 'move' : 'crosshair';
      return;
    }
    if (active.pointerId !== e.pointerId) return;
    if (!validDrag(active)) { cancelDrag(false); return; }
    updateDrag(active, point);
    drawRef.current();
  };
  const pointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const active = drag.current; if (!active) return;
    if (active.pointerId !== e.pointerId) return;
    if (!validDrag(active)) { cancelDrag(false); return; }
    updateDrag(active, position(e));
    const added = active.kind === 'draw' ? placedNote(active) : undefined;
    drag.current = null;
    cancelAnimationFrame(animation.current); animation.current = 0;
    if (canvas.current?.hasPointerCapture(e.pointerId)) canvas.current.releasePointerCapture(e.pointerId);
    if (canvas.current) canvas.current.style.cursor = '';
    // Capture release can synchronously deliver history/document changes.
    if (!validDrag(active)) { drawRef.current(); return; }
    const p = current.current;
    const edit = (label: string, change: (notes: Note[]) => Note[], action?: LocalEditAction) => {
      const accepted = editWithFeedback(p, label, change, action);
      if (!accepted && active.kind === 'erase') { deletion.current.remove(erasePreviewed.current); erasePreviewed.current.clear(); }
      if (!accepted && validDrag(active)) current.current.onSelect(new Set(active.selectionBefore));
      return accepted;
    };
    if (active.rows) finishRows(p,active.rows);
    else if ((active.kind === 'trim-start' || active.kind === 'trim-end') && active.region && active.deltaTick) p.onTrimRegion(active.region.id, active.kind === 'trim-start' ? 'start' : 'end', active.anchorTick + active.deltaTick);
    else if (active.kind === 'select') {
      const origin = { x: active.origin.x + active.scroll.x - scroll.current.x, y: active.origin.y + active.scroll.y - scroll.current.y };
      const x1 = Math.min(origin.x, active.point.x), x2 = Math.max(origin.x, active.point.x), y1 = Math.min(origin.y, active.point.y), y2 = Math.max(origin.y, active.point.y);
      for (const n of noteIndex().query(queryFor(x1, y1, x2, y2))) { const r = rectFor(n); if (r.x <= x2 && r.x + r.width >= x1 && r.y <= y2 && r.y + r.height >= y1) active.ids.add(n.id); }
      p.onSelect(active.ids);
    } else if (active.kind === 'draw' && added) edit('绘制音符', notes => [...notes, added], { kind: 'draw', id: added.id });
    else if (active.kind === 'erase' && active.ids.size) { if (edit('擦除音符', notes => notes.filter(n => !active.ids.has(n.id)), { kind: 'delete', ids: active.ids })) p.onSelect(new Set([...p.selected].filter(id => !active.ids.has(id)))); }
    else if (active.kind === 'velocity' && (active.velocityMode !== 'relative' || active.value !== 0)) edit('调整力度', notes => changeNoteVelocities(notes, active.ids, active.value, active.velocityMode));
    else if ((active.kind === 'move' || active.kind === 'resize') && (active.deltaTick || active.kind === 'move' && active.deltaPitch)) {
      const kind = active.kind;
      if (active.copyIds && kind === 'move') {
        const copied = dragNotes(active.selection!.notes, active.ids, 'move', active.deltaTick, active.deltaPitch).map(note => ({ ...note, id: active.copyIds!.get(note.id)!, midiSource: undefined }));
        if (edit('拖动复制音符', notes => [...notes, ...copied])) p.onSelect(new Set(copied.map(note => note.id)));
      } else edit(kind === 'move' ? '移动音符' : '调整显示时值', notes => dragNotes(notes, active.ids, kind, active.deltaTick, active.deltaPitch));
    }
    drawRef.current();
  };
  return <div className="piano-surface" data-testid="piano-roll" data-game-tick-inspection={!!gameInspection} data-keyboard-width={pianoRowHeaderWidth(!!props.drumRows)} data-range-guide={props.drumRows ? 'mapped-output' : 'instrument-root'} data-row-mode={props.drumRows ? 'drums' : 'piano'} onFocus={props.onFocus}>
    {gameInspection && <PianoGameTickRuler inspection={gameInspection} tempo={props.tempo} width={viewport.width} keyboardWidth={keyboardWidth()}
      scrollX={viewport.x} scale={scale()} onLocate={locateGamePoint} onClose={props.onCloseAgentGame && (() => { props.onCloseAgentGame?.(); canvas.current?.focus({ preventScroll: true }); })} />}
    <div className="piano-viewport" ref={container}><canvas id={canvasId} ref={canvas} data-roll-regions={props.multi?.sources.length} data-roll-notes={props.multi?.pattern.notes.length} data-keyboard-width={pianoRowHeaderWidth(!!props.drumRows)} data-range-min={noteBlockMidiRange((props.instruments ?? INSTRUMENTS).find(instrument=>instrument.id===props.track.instrumentId)?.rootMidi).min} data-range-max={noteBlockMidiRange((props.instruments ?? INSTRUMENTS).find(instrument=>instrument.id===props.track.instrumentId)?.rootMidi).max} data-zoom={props.zoom} data-row-height={rowHeight.current} data-scroll-x={scroll.current.x} data-scroll-y={scroll.current.y} tabIndex={0} title={props.drumRows ? '背景按映射后的实际子音符判断：范围外更暗；部分超出时半暗。触发编号不作为实际音高。' : (props.preset==='logic' ? '点琴键选同音高，拖过琴键选连续音域，Alt 仅试听。' : '点琴键试听。')+'Ctrl / ⌘ 切换琴键选区，Shift 追加连续音域。背景按当前轨道／绘制乐器的采样基准判断原版调音范围；范围外更暗，仍可自由编辑。'} aria-label={`${props.drumRows ? '鼓组触发卷帘，GM 编号从高到低。' : '钢琴卷帘。'}${props.preset === 'fl' ? '按下放置新音符后拖动可移动位置和音高；' : ''}拖动音符右边缘调整时值；按住标尺拖动定位；标尺下范围带的左右手柄裁剪当前副本；中键拖动平移；${props.preset === 'logic' ? '右键打开音符菜单；Alt / Option 拖动复制音符' : '右键擦除'}；Ctrl / Cmd 从音符、右边缘或空白处框选并替换选择，Shift 框选或与 Ctrl / Cmd 同按时追加选择；Esc 取消当前拖动；Ctrl / Cmd 加滚轮横向缩放，配合 Shift 纵向缩放；力度区多选拖动保留差值，检查器可统一设置力度。细框为当前副本播放范围，虚线为源片段结束。`} onContextMenu={openContextMenu} onDoubleClick={toggleSource} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onKeyDown={e => { if (keyboardContextMenu(e)) return; if (e.key === 'Escape' && (drag.current || props.isolated)) { e.preventDefault(); e.stopPropagation(); if (drag.current) cancelDrag(); else props.onToggleSource?.(); } }} onBlur={() => cancelDrag()} onPointerCancel={e => { if (drag.current?.pointerId === e.pointerId) cancelDrag(); }} onLostPointerCapture={e => { if (drag.current?.pointerId === e.pointerId) cancelDrag(); }} /></div>{contextMenu && <div ref={menuElement} data-glass-surface="menu" role="menu" aria-label="音符编辑菜单" tabIndex={-1} style={{ position: 'fixed', left: contextMenu.x, top: contextMenu.y, zIndex: 1000, width: 204, padding: 4, display: 'grid', gap: 0, border: '1px solid var(--border-strong)', borderRadius: 'var(--radius-card)', background: 'var(--glass-float)', boxShadow: '0 8px 28px var(--bg-canvas)' }} onPointerDown={event => event.stopPropagation()} onContextMenu={event => event.preventDefault()} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setContextMenu(null); }} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); closeContextMenu(); return; }
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
    }}><button role="menuitem" disabled={props.track.locked || !contextMenu.ids.size} onClick={() => contextEdit('duplicate')}>独立复制所选音符</button>{props.onMuteNotes && <button role="menuitem" disabled={props.track.locked || !contextMenu.ids.size} onClick={() => contextEdit('mute')}>
      {contextMenu.notes.some(n=>contextMenu.ids.has(n.id) && !n.muted) ? '静音所选音符' : '取消所选音符静音'}
    </button>}<button role="menuitem" disabled={props.track.locked || !contextMenu.ids.size} onClick={() => contextEdit('delete')}>删除所选音符</button><button role="menuitem" disabled={!props.pattern.notes.length} onClick={() => contextEdit('select-all')}>全选音符</button><small style={{ padding: '3px 5px', color: 'var(--fg-secondary)' }}>Alt / Option 拖动复制 · Esc 关闭</small></div>}{props.drumRows && <><button type="button" data-testid="locate-mapped-drums" disabled={!props.drumRows.some(row=>row.mapped)} style={{position:'absolute',top:3,left:4,width:pianoRowHeaderWidth(true)-8,height:21,padding:'1px 4px',fontSize:10,zIndex:1}} onClick={()=>{const notes=current.current.drumRows!.filter(row=>row.mapped).map(row=>newNote(0,row.midi)); if(!notes.length)return;cancelDrag();const plan=planPianoView({drums:true,notes,ppq:props.ppq,width:viewportWidth(),height:viewportHeight(),zoom:props.zoom,mode:'locate'});rowHeight.current=plan.rowHeight;setScroll(scroll.current.x,plan.y);props.onRowHeight?.(plan.rowHeight);publishViewport();drawRef.current();}}>定位已映射 · {props.drumRows.filter(row=>row.mapped).length}</button><DrumRowHeaders editing={props.editingDrum} top={RULER} rows={props.drumRows} viewport={viewport} height={Math.max(0,viewport.height-RULER-velocityHeight())}
      onScroll={delta=>setScroll(scroll.current.x,scroll.current.y+delta)}
      onPlay={midi=>{props.onFocus();props.onAudition(midi);}}
      onSelect={props.onSelectRows && !props.track.locked ? selectTrigger : undefined}
      onEdit={props.track.locked ? undefined : props.onEditDrum} /></>}<EditorScrollbar orientation="vertical" label="钢琴卷帘垂直滚动" controls={canvasId} value={viewport.y} viewportSize={Math.max(1, viewport.height - RULER - velocityHeight())} contentSize={rowHeight.current * 128} onChange={value => setScroll(scroll.current.x, value)} /><EditorScrollbar orientation="horizontal" label="钢琴卷帘水平滚动" controls={canvasId} value={viewport.x} viewportSize={Math.max(1, viewport.width - keyboardWidth())} contentSize={contentWidth()} onChange={value => setScroll(value, scroll.current.y)} /><span className="piano-scroll-corner" aria-hidden="true" /></div>;
}
