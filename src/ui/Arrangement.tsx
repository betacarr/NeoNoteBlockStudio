import { TrackHeaderWheel } from './track-header-wheel';
import { arrangementGroupMembers, arrangementMoveSources, SIBLING_TRACKS_ONLY, arrangementTrackStep, canArrangeGroup, visibleArrangementTracks, type ArrangementTrackAction } from '../core/arrangement-track-groups';
import { canvasTokens } from './canvas-tokens';
import { formatAgentTarget, type AgentTarget } from '../agent/edit-target';
import { inspectTrackDelete } from '../core/track-management';
import { planAudioSplit, type AudioTrimEdge } from '../core/audio-region-edit';
import { visibleFirstBeat, type AudioTempoAction } from '../core/audio-tempo';
import { AudioRegion } from './AudioRegion';
import { ClipPlacementOutline, type ClipPlacement } from './ClipPlacementOutline';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Crosshair, CaretDown, CaretRight, LockSimple, Plus } from '@phosphor-icons/react';
import type { AudioClip, Pattern, Preferences, Project, Region, ShortcutPreset, Track } from '../core/types';
import { ARRANGEMENT_AUDIO_FORMAT_LABEL, audioTrackChildren, audioTrackParents } from '../core/audio-clips';
import { midiRegionChords, regionChords, type ChordGroupEdit, type ChordTrackPosition, type RegionChordAction } from '../core/chord-track';
import { playbackEndTick, type WaveformPeaks } from '../core/reference';
import type { MeterMap } from '../core/meter';
import { arrangementTrackVisibility } from '../core/arrangement-track-visibility';
import { InstrumentBlock } from './InstrumentBlock';
import { ReferenceHeader, ReferenceLane } from './ReferenceTrack';
import { regionPreviewGeometry } from './arrangement-preview';
import { regionDragPreview, type RegionDragPreview } from './region-drag-preview';
import { ArrangementNoteCache } from './arrangement-note-cache';
import { folderMidiGeometry, FOLDER_MIDI_PITCH_BANDS } from './folder-midi-summary';
import { captureEditorPointer } from './pointer-capture';
import { startHorizontalEdgeScroll, startVerticalEdgeScroll } from './edge-scroll';
import { arrangementTrackAt } from './arrangement-track-drop';
import { ArrangementGroupGesture, type ArrangementGestureContext, type ArrangementGroupPreview, type ArrangementGroupRegionPreview } from './arrangement-group-gesture';
import type { RegionMove } from '../core/region-batch';
import { useChordGroupGesture } from './chord-group-gesture';

function MiniNotes({ pattern, region, color, offset, width, regionWidth, indexes, appearance, prepend = 0 }: { appearance?: Preferences['appearance']; pattern: Pattern; region: Region; color: string; offset: number; width: number; regionWidth: number; indexes: ArrangementNoteCache; prepend?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const index = indexes.get(pattern.id)!;
  const pitches = useMemo(() => ({ low: index.lowPitch - 2, high: index.highPitch + 2 }), [index]);
  useLayoutEffect(() => {
    const element = ref.current!;
    let lastWidth = 0, lastHeight = 0, lastDpr = 0;
    const draw = () => {
      const w = element.clientWidth, h = element.clientHeight, dpr = window.devicePixelRatio || 1;
      // ResizeObserver also notifies on mount, after the synchronous first paint.
      if (!w || !h || (w === lastWidth && h === lastHeight && dpr === lastDpr)) return;
      lastWidth = w; lastHeight = h; lastDpr = dpr;
      element.width = Math.round(w * dpr); element.height = Math.round(h * dpr);
      const c = element.getContext('2d')!; c.scale(element.width / w, element.height / h);
      c.fillStyle = color;
      // A left extension will prepend source silence on commit. Apply that shift
      // to the preview origin, without cloning a potentially large note array.
      const geometry = regionPreviewGeometry(pattern, prepend ? { ...region, offset: region.offset - prepend } : region, { offset, width: w, regionWidth }, index);
      for (const note of geometry.notes) c.fillRect(note.x, 18 + (pitches.high - note.midi) / (pitches.high - pitches.low + 1) * (h - 23), note.width, 2);
      c.strokeStyle = canvasTokens()['border-strong'];
      for (const x of geometry.dividers) { c.beginPath(); c.moveTo(x, 17); c.lineTo(x, h); c.stroke(); }
    };
    const observer = new ResizeObserver(draw); observer.observe(element); draw(); return () => observer.disconnect();
  }, [pattern, region, color, offset, width, regionWidth, prepend, pitches, index, appearance]);
  return <canvas ref={ref} className="region-notes" style={{ left: offset, width }} />;
}
function FolderMidiSummary({sources,left,width,scale,collapsed,appearance}:{
  appearance?: Preferences['appearance'];
  sources:Parameters<typeof folderMidiGeometry>[0]; left:number;width:number;scale:number;collapsed:boolean;
}) {
  const ref=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    const canvas=ref.current, h=34;
    if(!canvas || width<=0)return;
    const dpr=window.devicePixelRatio||1;
    canvas.width=Math.max(1,Math.round(width*dpr));canvas.height=Math.round(h*dpr);
    const ctx=canvas.getContext('2d');if(!ctx)return;
    ctx.scale(canvas.width/width,canvas.height/h);
    const geometry=folderMidiGeometry(sources,{left,width,scale});
    const colors=canvasTokens();
    ctx.globalAlpha=collapsed?.28:.15;ctx.fillStyle=colors['fg-muted'];
    for(const clip of geometry.clips)ctx.fillRect(clip.x,1,clip.width,h-2);
    ctx.globalAlpha=collapsed?.54:.27;ctx.fillStyle=colors['fg-secondary'];
    for(const start of geometry.starts)ctx.fillRect(start,1,1,h-2);
    ctx.globalAlpha=collapsed?.83:.46;ctx.fillStyle=colors['fg-primary'];
    for(const note of geometry.notes)ctx.fillRect(note.x,4+note.band*25/(FOLDER_MIDI_PITCH_BANDS-1),note.width,1.5);
  },[sources,left,width,scale,collapsed,appearance]);
  return <canvas className="folder-midi-summary" aria-hidden="true" data-testid="folder-midi-summary" ref={ref} style={{left,width}}/>;
}
interface Props {
  showMixer?: boolean;
  appearance?: Preferences['appearance'];
  placement?: React.RefObject<ClipPlacement | null>;
  trackJump?:{id:string};
  onTrackLocated?:(request:{id:string})=>void;
  onTrackDelete?: (id:string)=>void;
  onAddDrumTrack?: () => void;
  showChordTrack?: boolean;
  onToggleChordTrack?: () => void;
  onEditGlobalChord?: (groupStart: number, chordStart: number) => void;
  onCreateGlobalChord?: (tick?: number) => void;
  onDeleteGlobalChord?: (groupStart: number, chordStart: number) => void;
  selectedGlobalChord?: ChordTrackPosition;
  onSelectGlobalChord?: (position?: ChordTrackPosition) => void;
  onEditChordGroup?: (project: Project, groupStart: number, edit: ChordGroupEdit, tick: number) => void;
  audioPeaks?: Record<string, WaveformPeaks>;
  onAudioDrop?: (files:File[], tick:number, trackId?:string)=>void;
  onImportAudio?: (trackId: string) => void;
  onFilesDrop?: (files:File[], tick:number, trackId?:string)=>void;
  selectedAudioClips?: ReadonlySet<string>;
  onAudioSelect?: (ids: Set<string>, primaryId?: string) => void;
  hasUsedStemSplitter?: boolean;
  preset?: ShortcutPreset;
  cycleRange?: { start: number; end: number };
  cycleEnabled?: boolean;
  onCycleChange?: (range: { start: number; end: number }) => void;
  onCycleClear?: () => void;
  onMidiChordAction?: (region: Region, action: RegionChordAction, ids?: ReadonlySet<string>) => void;
  onAudioTrim?: (id: string, edge: AudioTrimEdge, tick: number) => void;
  onAudioMove?: (id:string,start:number,trackId:string)=>void;
  onAudioAction?: (clip:AudioClip,action:'split'|'split-at-playhead'|'export-wav'|'mute'|'delete'|'relink'|'chords'|'edit-chords'|'apply-chords'|'read-chords'|'drop-chords'|AudioTempoAction)=>void;
  project: Project; meter: MeterMap; snap: number; selectedRegion: string; selectedTrack: string; zoom: number; playhead: number;
  gestureOwner?: object; getGestureOwner?: () => object;
  instrumentFilter?: string;
  selectedRegions?: ReadonlySet<string>;
  onRegionSelection?: (ids: Set<string>, primaryId?: string) => void;
  onRegionGroupChange?: (changes: RegionMove[]) => void;
  onRegionGroupCopy?: (changes: RegionMove[]) => void;
  onMuteRegions?: (region: Region) => void;
  onRegionAction?: (region: Region, action: 'copy' | 'cut' | 'paste' | 'delete' | 'duplicate') => void;
  onNumberPending?: (field: string, pending: boolean) => void;
  onGestureMessage?: (message: string) => void;
  onSelect: (region: Region) => void; onTrack: (track: Track) => void;
  onTrackOpen?: (track: Track) => void;
  onTrackChange: (id: string, patch: Partial<Track>) => void;
  onRegionChange: (id: string, patch: Partial<Region>) => void;
  onTrimRegion: (id: string, edge: 'start' | 'end', tick: number) => void;
  onAddTrack: () => void; onArrangementTrackAction?: (action: ArrangementTrackAction) => void; onCreateRegion: (trackId: string, tick: number) => void; onSeek: (tick: number) => void; onFocus: () => void;
  referencePeaks?: WaveformPeaks;
  onReferenceChange: (patch: { startTick?: number; gain?: number }) => void; onReferenceRemove: () => void;
}
type Drag = {
  region: Region; x: number; scroll: number; pointer: number; edge: 'start' | 'end' | null; stop: () => void;
  copying: boolean;
  clientX: number; clientY: number; y: number; moved: boolean; scroller?: ReturnType<typeof startHorizontalEdgeScroll>;
  scrollY: number; lastScrollTop: number; verticalScroller?: ReturnType<typeof startVerticalEdgeScroll>;
  onPreviewExtent?: (owner: object, endTick?: number) => void;
  onTrackDropPreview?: (owner: object, trackId?: string, blocked?: boolean) => void;
  target: { region: Region; patternId: string; notes: Pattern['notes']; sourceLength: number; trackId: string; scale: number; meter: MeterMap; step: number; owner?: object; scroll: HTMLDivElement | null; element: HTMLDivElement; tracks: readonly Track[]; trackTop: number };
};
type TrackPreview = RegionDragPreview & { track?: Track; offsetY: number; blocked: boolean };
interface RegionClipProps {
  appearance?: Preferences['appearance'];
  pattern: Pattern; region: Region; track: Track; scale: number; meter: MeterMap; step: number;
  tracks: readonly Track[]; trackTop: number;
  selected: boolean; scroll: React.RefObject<HTMLDivElement | null>;
  left: number; viewportWidth: number; scrollDirection?: number; visibleLane: boolean;
  indexes: ArrangementNoteCache;
  gestureOwner?: object; getGestureOwner?: () => object;
  onPreviewExtent?: (owner: object, endTick?: number) => void;
  onTrackDropPreview?: (owner: object, trackId?: string, blocked?: boolean) => void;
  selectedRegions?: ReadonlySet<string>;
  externalPreview?: ArrangementGroupRegionPreview; externalLabel?: string;
  onMarqueeStart?: (event: React.PointerEvent<HTMLDivElement>, clickedRegion?: Region) => void;
  onGroupMoveStart?: (event: React.PointerEvent<HTMLDivElement>, region: Region) => void;
  onToggleSelect?: (region: Region) => void;
  onSelectOnly?: (region: Region) => void;
  preset?: ShortcutPreset;
  onCopy?: (changes: RegionMove[]) => void;
  onContextMenu?: (region: Region, x: number, y: number) => void;
  onChordDrop?: (region: Region, x: number, y: number) => boolean;
  isGroupGestureActive?: () => boolean;
  onSelect: Props['onSelect']; onFocus: Props['onFocus']; onRegionChange: Props['onRegionChange']; onTrimRegion: Props['onTrimRegion'];
}

function RegionClip({ appearance, pattern, region, track, tracks, trackTop, scale, meter, step, selected, selectedRegions, externalPreview, externalLabel, onMarqueeStart, onGroupMoveStart, onToggleSelect, onSelectOnly, preset, onCopy, onContextMenu, onChordDrop, isGroupGestureActive, scroll, left, viewportWidth, scrollDirection = 0, visibleLane, indexes, gestureOwner, getGestureOwner, onPreviewExtent, onTrackDropPreview, onSelect, onFocus, onRegionChange, onTrimRegion }: RegionClipProps) {
  const drag = useRef<Drag | null>(null);
  const element = useRef<HTMLDivElement>(null);
  const current = useRef({ pattern, region, track, tracks, trackTop, scale, meter, step, scroll, gestureOwner, getGestureOwner });
  current.current = { pattern, region, track, tracks, trackTop, scale, meter, step, scroll, gestureOwner, getGestureOwner };
  const [localPreview, setPreview] = useState<TrackPreview | null>(null);
  const preview = externalPreview ?? localPreview;
  const copying = !!preview && (externalPreview?.copying || drag.current?.copying);
  const shown = preview?.region ?? region;
  const regionWidth = Math.max(12, shown.length * scale), contentLeft = shown.start * scale + 1;
  // Anchor tiles to the clip, not the moving viewport. Retain half a screen for
  // reversals and prepaint a full screen in the last horizontal direction.
  const tiles = [];
  if ((visibleLane || preview?.track) && viewportWidth > 0) {
    const start = Math.max(0, left - contentLeft - viewportWidth * (scrollDirection < 0 ? 1 : .5));
    const end = Math.min(regionWidth - 2, left - contentLeft + viewportWidth * (scrollDirection > 0 ? 2 : 1.5));
    for (let x = Math.floor(start / viewportWidth) * viewportWidth; x < end && start < end; x += viewportWidth) {
      tiles.push(<MiniNotes key={x} appearance={appearance} pattern={pattern} region={shown} color={region.color ?? track.color}
        offset={x} width={Math.min(viewportWidth, regionWidth - 2 - x)} regionWidth={regionWidth - 2}
        indexes={indexes} prepend={preview?.prepend} />);
    }
  }
  const planFor = (active: Drag, x: number, y: number) => {
    const pixels = x - active.x + (scroll.current?.scrollLeft ?? 0) - active.scroll;
    const origin = active.edge === 'end' ? active.region.start + active.region.length : active.region.start;
    const tick = Math.abs(pixels) < 2 ? origin : active.target.meter.snap(origin + pixels / active.target.scale, active.target.step);
    const base = regionDragPreview(active.region, active.target.sourceLength, active.edge, tick);
    if (active.edge) return { tick, preview: { ...base, offsetY: 0, blocked: false } as TrackPreview };
    const element = active.target.scroll, bounds = element?.getBoundingClientRect();
    const destination = element && bounds ? arrangementTrackAt(active.target.tracks, y, {
      top: bounds.top + element.clientTop, height: element.clientHeight, scrollTop: element.scrollTop, trackTop: active.target.trackTop,
    }) : undefined;
    const outsideX = destination?.id !== active.region.trackId && element && bounds
      && (x < bounds.left + element.clientLeft || x >= bounds.left + element.clientLeft + element.clientWidth);
    const nextTrack = outsideX ? undefined : destination;
    const offsetY = nextTrack ? (active.target.tracks.findIndex(item => item.id === nextTrack.id) - active.target.tracks.findIndex(item => item.id === active.region.trackId)) * 52 : 0;
    return { tick, preview: { ...base, region: { ...base.region, trackId: nextTrack?.id ?? active.region.trackId }, track: nextTrack, offsetY, blocked: !nextTrack || nextTrack.locked || nextTrack.kind === 'audio' } };
  };
  const valid = (active: Drag) => {
    const p = current.current, t = active.target, original = active.region;
    return !p.track.locked && p.track.id === t.trackId && p.region === t.region
      && p.region.id === original.id && p.region.trackId === original.trackId && p.region.patternId === original.patternId
      && p.region.start === original.start && p.region.length === original.length && p.region.offset === original.offset && p.region.loop === original.loop
      && p.pattern.id === t.patternId && p.pattern.notes === t.notes && p.pattern.length === t.sourceLength
      && p.scale === t.scale && p.meter === t.meter && p.step === t.step
      && p.tracks === t.tracks && p.trackTop === t.trackTop
      && p.scroll.current === t.scroll && element.current === t.element
      && p.gestureOwner === t.owner && (!p.getGestureOwner || p.getGestureOwner() === t.owner);
  };
  const finish = (clearPreview = true) => {
    const active = drag.current; if (!active) return;
    drag.current = null;
    if (clearPreview) setPreview(null);
    active.scroller?.stop();
    active.verticalScroller?.stop();
    active.stop();
    active.onPreviewExtent?.(active, undefined);
    active.onTrackDropPreview?.(active);
  };
  const movedFromAnchor = (active: Drag, x: number, y: number) => Math.abs(x - active.x) >= 2 || Math.abs(y - active.y) >= 2
    || (active.target.scroll?.scrollLeft ?? 0) !== active.scroll || (active.target.scroll?.scrollTop ?? 0) !== active.scrollY;
  const updatePreview = (active: Drag) => {
    if (drag.current !== active) return;
    if (!valid(active)) { finish(); return; }
    active.moved ||= movedFromAnchor(active, active.clientX, active.clientY);
    if (!active.moved) return;
    active.lastScrollTop = active.target.scroll?.scrollTop ?? 0;
    const next = planFor(active, active.clientX, active.clientY).preview;
    setPreview(previous => previous && previous.region.start === next.region.start && previous.region.length === next.region.length && previous.region.offset === next.region.offset && previous.prepend === next.prepend && previous.track === next.track && previous.blocked === next.blocked && previous.offsetY === next.offsetY ? previous : next);
    if (active.moved) {
      active.onPreviewExtent?.(active, next.blocked ? undefined : next.region.start + next.region.length);
      if (drag.current !== active) return;
      if (!valid(active)) { finish(); return; }
      if (!active.edge) active.onTrackDropPreview?.(active, next.track?.id, next.blocked);
    }
    if (drag.current === active && !valid(active)) finish();
  };
  useLayoutEffect(() => {
    const active = drag.current; if (!active) return;
    if (!valid(active)) finish();
    else if ((active.target.scroll?.scrollTop ?? 0) !== active.lastScrollTop) updatePreview(active);
  });
  useEffect(() => () => finish(false), []);
  const clipColor = region.color ?? preview?.track?.color ?? track.color;
  return <div ref={element} tabIndex={-1} data-testid="region" data-region-id={region.id} data-muted={region.muted || undefined} data-track-id={region.trackId} data-drop-track-id={preview?.track?.id} data-drop-blocked={preview?.blocked || undefined} data-copy-preview={copying || undefined} className={`region ${selected ? 'selected' : ''}${preview ? ' dragging' : ''}${preview?.blocked ? ' drop-blocked' : ''}`} style={{ left: shown.start * scale, width: regionWidth, '--voice': clipColor, transform: preview?.offsetY ? `translateY(${preview.offsetY}px)` : undefined, overflow: copying ? 'visible' : undefined } as CSSProperties} title={(region.muted ? '片段已静音 · ' : '') + (preset === 'logic' ? '拖动移动片段；Alt / Option 拖动复制；拖动左右手柄裁剪；Esc 取消' : '拖动移动片段到其它轨道；拖动左右手柄裁剪；Esc 取消当前拖动')}
    onContextMenu={event => { if (!onContextMenu) return; event.preventDefault(); event.stopPropagation(); onFocus(); if (!selected) onSelectOnly?.(region); onContextMenu(region, event.clientX, event.clientY); }}
    onKeyDown={event => { if (onContextMenu && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); onFocus(); if (!selected) onSelectOnly?.(region); onContextMenu(region, bounds.left, bounds.bottom); } }}
    onPointerDown={event => {
      if (drag.current || isGroupGestureActive?.() || getGestureOwner && getGestureOwner() !== gestureOwner) return;
      event.stopPropagation();
      if (event.button === 0 && (event.ctrlKey || event.metaKey) && onMarqueeStart) { event.preventDefault(); onFocus(); onMarqueeStart(event, region); return; }
      if (event.button === 0 && event.shiftKey && onToggleSelect) { event.preventDefault(); onToggleSelect(region); onFocus(); return; }
      const handle = event.target as HTMLElement, edge = handle.classList.contains('region-resize');
      if (edge && onSelectOnly) onSelectOnly(region); else onSelect(region);
      onFocus();
      if (event.button !== 0) return;
      event.preventDefault();
      if (!edge && selectedRegions && selectedRegions.size > 1 && selectedRegions.has(region.id) && onGroupMoveStart) { onGroupMoveStart(event, region); return; }
      if (track.locked) return;
      const active: Drag = { region: { ...region }, copying: !edge && preset === 'logic' && event.altKey && !!onCopy, x: event.clientX, y: event.clientY, clientX: event.clientX, clientY: event.clientY, scrollY: scroll.current?.scrollTop ?? 0, lastScrollTop: scroll.current?.scrollTop ?? 0, moved: false, onPreviewExtent, onTrackDropPreview, scroll: scroll.current?.scrollLeft ?? 0, pointer: event.pointerId, edge: handle.classList.contains('region-resize') ? handle.classList.contains('region-resize-start') ? 'start' : 'end' : null, stop: () => {},
        target: { region, patternId: pattern.id, notes: pattern.notes, sourceLength: pattern.length, trackId: track.id, scale, meter, step, owner: gestureOwner, scroll: scroll.current, element: event.currentTarget, tracks, trackTop } };
      drag.current = active;
      const stop = captureEditorPointer(event.currentTarget, event.pointerId, () => finish());
      if (drag.current === active) { active.stop = stop; if (!valid(active)) finish(); }
      else stop();
    }}
    onPointerMove={event => {
      const active = drag.current; if (!active || active.pointer !== event.pointerId) return;
      if (!valid(active)) { finish(); return; }
      active.clientX = event.clientX;
      active.clientY = event.clientY;
      updatePreview(active);
      if (drag.current !== active) return;
      active.scroller?.move(active.clientX);
      active.verticalScroller?.move(active.clientY);
      if (active.moved && !active.scroller && active.target.scroll) {
        const scroller = startHorizontalEdgeScroll(active.target.scroll, active.clientX, {
          isActive: () => { if (drag.current !== active) return false; if (valid(active)) return true; finish(); return false; },
          onScroll: () => updatePreview(active),
        });
        if (drag.current === active) active.scroller = scroller; else scroller.stop();
      }
      if (active.moved && !active.edge && !active.verticalScroller && active.target.scroll && active.target.scroll.scrollHeight > active.target.scroll.clientHeight) {
        const scroller = startVerticalEdgeScroll(active.target.scroll, active.clientY, {
          isActive: () => { if (drag.current !== active) return false; if (valid(active)) return true; finish(); return false; },
          onScroll: () => updatePreview(active),
        });
        if (drag.current === active) active.verticalScroller = scroller; else scroller.stop();
      }
    }}
    onPointerUp={event => {
      const active = drag.current; if (!active || active.pointer !== event.pointerId) return;
      if (!valid(active)) { finish(); return; }
      // Selecting a clip can resize the heading and move the viewport under a
      // stationary pointer. Only a real pointer/scroll displacement is a drag.
      if (!active.moved && !movedFromAnchor(active, event.clientX, event.clientY)) { finish(); return; }
      const { tick, preview: next } = planFor(active, event.clientX, event.clientY);
      finish();
      // Releasing capture may synchronously dispatch another edit or teardown.
      if (!valid(active)) return;
      if (!active.edge && !active.copying && onChordDrop?.(region, event.clientX, event.clientY)) return;
      if (next.blocked) return;
      if (next.region.start !== active.region.start || next.region.length !== active.region.length || next.region.trackId !== active.region.trackId) {
        if (active.edge) onTrimRegion(region.id, active.edge, tick);
        else if (active.copying) onCopy?.([{ id: region.id, start: next.region.start, trackId: next.region.trackId }]);
        else onRegionChange(region.id, { start: next.region.start, ...(next.region.trackId !== active.region.trackId ? { trackId: next.region.trackId } : {}) });
      }
    }}
    onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) finish(); }} onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) finish(); }}>
    {copying && <div data-testid="region-copy-origin" aria-hidden="true" style={{ position: 'absolute', left: (region.start - shown.start) * scale, top: -(preview?.offsetY ?? 0), width: Math.max(12, region.length * scale), height: 44, background: region.color ?? track.color, border: '1px dashed var(--accent)', borderRadius: 'var(--radius-clip)', opacity: .6, pointerEvents: 'none', overflow: 'hidden' }}><span className="region-label">{region.muted ? '静音 · ' : ''}{region.name??pattern.name}</span></div>}
    {tiles}
    {shown.chords?.length ? <div className="audio-region-chords" aria-label="片段和弦">{midiRegionChords(shown)?.filter(chord =>
      chord.end * scale >= left - contentLeft && chord.start * scale <= left - contentLeft + viewportWidth).map(chord =>
        <span key={chord.start} style={{ left: chord.start * scale, width: (chord.end - chord.start) * scale }} title={chord.name}>{chord.name}</span>)}</div> : null}
    <span className="region-label">{region.muted ? '静音 · ' : ''}{region.name??pattern.name}{shown.loop ? ' ↻' : ''}</span><span className="region-resize region-resize-start" title="调整片段开始边界" /><span className="region-resize" title="调整片段结束边界" />
    {preview && !drag.current?.edge && (!externalPreview || externalLabel) && <span className="region-drop-label" role="status">{externalLabel ?? (preview.blocked ? preview.track?.locked ? '目标轨道已锁定' : '请移回音符轨道' : `${copying ? '复制 ' : ''}→ ${preview.track?.name}`)}</span>}
  </div>;
}

type ChordMenuTarget = { tick: number } | ChordTrackPosition;
const isChordDeleteKey = (event: React.KeyboardEvent) => (event.key === 'Delete' || event.key === 'Backspace')
  && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;

function navigateClipMenu(event: React.KeyboardEvent<HTMLDivElement>, close: () => void) {
  event.stopPropagation();
  if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close(); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
}

export function Arrangement(props: Props) {
  const [trackMenu,setTrackMenu]=useState<{id:string;x:number;y:number;owner:Project;tick?:number;folderId?:string}>();
  const trackMenuElement=useRef<HTMLDivElement>(null);
  const closeTrackMenu=()=>{const id=trackMenu?.id;setTrackMenu(undefined);const header=[...document.querySelectorAll<HTMLElement>('[data-sort-row-id]')].find(n=>n.dataset.sortRowId===id);(header?.querySelector<HTMLElement>('.track-group-label')??header)?.focus();};
  const showTrackMenu=(track:Track,x:number,y:number,tick?:number)=>{props.onTrack(track);setAudioMenu(undefined);setRegionMenu(undefined);setTrackMenu({id:track.id,tick,x:Math.max(4,Math.min(x,window.innerWidth-265)),y:Math.max(4,Math.min(y,window.innerHeight-258)),owner:props.project});};
  useEffect(()=>{if(!trackMenu)return;const outside=(e:PointerEvent)=>{if(!trackMenuElement.current?.contains(e.target as Node))setTrackMenu(undefined);};document.addEventListener('pointerdown',outside);const frame=requestAnimationFrame(()=>(trackMenuElement.current?.querySelector<HTMLElement>('button:not([disabled])')??trackMenuElement.current)?.focus());return()=>{document.removeEventListener('pointerdown',outside);cancelAnimationFrame(frame);};},[trackMenu]);
  useEffect(()=>setTrackMenu(undefined),[props.project,props.instrumentFilter]);
  const [audioMenu,setAudioMenu]=useState<{clip:AudioClip;x:number;y:number;section?: 'processing' | 'chords' | 'tempo'}>();
  const [regionMenu, setRegionMenu] = useState<{ region: Region; x: number; y: number; chords?: boolean }>();
  const clipMenuElement = useRef<HTMLDivElement>(null), clipMenuTrigger = useRef<HTMLElement | null>(null);
  const clipMenuId = audioMenu?.clip.id ?? regionMenu?.region.id;
  const closeClipMenu = (restoreFocus = false) => {
    setAudioMenu(undefined); setRegionMenu(undefined);
    if (restoreFocus) clipMenuTrigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!clipMenuId) return;
    const outside = (event: PointerEvent) => { if (!clipMenuElement.current?.contains(event.target as Node)) closeClipMenu(); };
    (clipMenuElement.current?.querySelector<HTMLElement>('button:not(:disabled)') ?? clipMenuElement.current)?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [clipMenuId]);
  const [chordMenu, setChordMenu] = useState<{ target: ChordMenuTarget; x: number; y: number; trigger: HTMLElement }>();
  const chordMenuElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!chordMenu) return;
    chordMenuElement.current?.querySelector('button')?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!chordMenuElement.current?.contains(event.target as Node)) setChordMenu(undefined);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [chordMenu]);
  useEffect(() => setChordMenu(undefined), [props.project, props.showChordTrack]);
  useEffect(() => { setRegionMenu(undefined); setAudioMenu(undefined); }, [props.project]);
  const showRegionMenu = (region: Region, x: number, y: number) => {
    clipMenuTrigger.current = document.activeElement as HTMLElement | null;
    setAudioMenu(undefined); setRegionMenu({ region, x, y });
  };
  const showAudioMenu = (clip: AudioClip, x: number, y: number) => {
    clipMenuTrigger.current = document.activeElement as HTMLElement | null;
    setRegionMenu(undefined); setAudioMenu({ clip, x, y });
  };
  const { project, zoom, meter } = props, scale = zoom / project.ppq, end = playbackEndTick(project, props.referencePeaks?.duration);
  function showChordMenu(target: ChordMenuTarget, trigger: HTMLElement, x: number, y: number) {
    setTrackMenu(undefined);
    setAudioMenu(undefined);
    setRegionMenu(undefined);
    if (!('tick' in target)) props.onSelectGlobalChord?.(target);
    setChordMenu({ target, trigger, x, y });
  }
  type Folder = NonNullable<Project['arrangementTrackGroups']>[number];
  type Row = { track: Track; group?: Folder; folderSource?: Track; depth?: number };
  const arrangedRows = useMemo<Row[]>(() => {
    const available = new Set(arrangementTrackVisibility(project,props.instrumentFilter).display.map(track=>track.id));
    const groups = arrangementGroupMembers(project);
    if (!groups.length) return project.tracks.filter(track=>available.has(track.id)).map(track=>({track}));
    const byId = new Map(groups.map(group=>[group.id,group]));
    const expanded = {...project, arrangementTrackGroups: groups.map(group=>({...group,collapsed:false}))};
    return visibleArrangementTracks(expanded,available).flatMap<Row>(({track,group,anchor})=>{
      if (!group) return [{track}];
      const folder = byId.get(group.id)!;
      // This locked geometry placeholder occupies one 52px slot for common y calculations.
      // It is never in Project.tracks, has no clips, and is not selectable or directly editable.
      const header:Row = {group:folder,folderSource:track,track:{...track,id:'folder:'+folder.id,name:folder.name,kind:'audio',locked:true}};
      if (folder.collapsed) return anchor?[header]:[];
      return anchor?[header,{track,group:folder,depth:1}]:[{track,group:folder,depth:1}];
    });
  }, [project.tracks, project.arrangementTrackGroups, props.instrumentFilter]);
  const visibleTracks = useMemo(() => arrangedRows.map(row => row.track), [arrangedRows]);
  const selectableTracks = useMemo(() => arrangedRows.filter(row=>!row.folderSource).map(row=>row.track), [arrangedRows]);
  const arrangedGroupIds = useMemo(() => new Set(arrangementGroupMembers(project).flatMap(group => group.trackIds)), [project.tracks, project.arrangementTrackGroups]);
  const [markedTracks, setMarkedTracks] = useState<string[]>([]);
  const selectionAnchor = useRef<string | null>(null);
  const selectableById = useMemo(() => new Map(selectableTracks.map(track => [track.id, track])), [selectableTracks]);
  const selectedIds = markedTracks.filter(id => selectableById.has(id));
  const markedSet = new Set(selectedIds);
  const checkedTracks = selectedIds.filter(id => canArrangeGroup(selectableById.get(id)!) && !arrangedGroupIds.has(id));
  // Folding a group must not temporarily hide and later re-activate a drag source.
  useEffect(() => {
    setMarkedTracks(old => old.every(id => selectableById.has(id)) ? old : old.filter(id => selectableById.has(id)));
  }, [selectableById]);
  useEffect(() => { setMarkedTracks([]); selectionAnchor.current = null; }, [project.id, props.instrumentFilter]);
  function selectHeader(track: Track, modifiers?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    const legal = selectableTracks.filter(canArrangeGroup).map(t => t.id);
    if (!modifiers || !(modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey) || !legal.includes(track.id)) {
      setMarkedTracks([track.id]); selectionAnchor.current = track.id; props.onTrack(track); return;
    }
    const previous = selectedIds.length ? selectedIds : legal.includes(props.selectedTrack) ? [props.selectedTrack] : [];
    if (modifiers.shiftKey) {
      const anchor = selectionAnchor.current ?? props.selectedTrack;
      const a = legal.indexOf(anchor), b = legal.indexOf(track.id);
      const range = a < 0 ? [track.id] : legal.slice(Math.min(a,b), Math.max(a,b) + 1);
      setMarkedTracks(modifiers.ctrlKey || modifiers.metaKey ? [...new Set([...previous, ...range])] : range);
      if (a < 0) selectionAnchor.current = track.id;
      props.onTrack(track); return;
    }
    selectionAnchor.current = track.id;
    if (previous.includes(track.id)) {
      const next = previous.filter(id => id !== track.id); setMarkedTracks(next);
      if (props.selectedTrack === track.id) { const first = visibleTracks.find(t => t.id === next.at(-1)); if (first) props.onTrack(first); }
    } else { setMarkedTracks([...previous, track.id]); props.onTrack(track); }
  }
  const canGroupSelection = checkedTracks.length >= 2 && checkedTracks.length === selectedIds.length;
  const groupingModifier = /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+';
  function groupMarkedTracks() {
    if (!canGroupSelection || !props.onArrangementTrackAction) return;
    let n = 1; const names = new Set(arrangementGroupMembers(project).map(group => group.name));
    while (names.has('分组 ' + n)) n++;
    props.onArrangementTrackAction({type:'create',ids:checkedTracks,groupId:crypto.randomUUID(),name:'分组 '+n});
    setMarkedTracks([]); selectionAnchor.current = null;
  }
  type DropRow = { id: string; after: boolean };
  const dragTrack = useRef<{ id: string; sources?: readonly string[]; rows: Row[]; wholeGroup: boolean; pointerId: number; startX: number; startY: number; moved: boolean } | null>(null);
  const suppressTrackClick = useRef(false);
  const [dropRow, setDropRow] = useState<DropRow | null>(null);
  const [draggingTracks, setDraggingTracks] = useState<ReadonlySet<string> | null>(null);
  const rowMotion = useRef(new WeakMap<Element,Animation>());
  const nextReorder = useRef<{ top: number; left:number; positions?: Map<Element,number>; fold?: {id:string;expanding:boolean} } | null>(null);
  const visualRows = () => [...(headers.current?.querySelectorAll<HTMLElement>('[data-sort-row-id]') ?? []), ...(scroll.current?.querySelectorAll<HTMLElement>('[data-sort-track-id]') ?? [])];
  function animateNextReorder(fold?:{id:string;expanding:boolean}) {
    const snapshot = {
      fold,
      top: scroll.current?.scrollTop ?? 0,
      left: scroll.current?.scrollLeft ?? 0,
      positions: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? undefined
        : new Map(visualRows().map(element => [element, element.getBoundingClientRect().top])),
    };
    nextReorder.current = snapshot;
    requestAnimationFrame(() => { if (nextReorder.current === snapshot) nextReorder.current = null; });
  }
  useLayoutEffect(() => {
    const snapshot = nextReorder.current;
    if (!snapshot) return;
    nextReorder.current = null;
    const timeline = scroll.current;
    if (timeline) {
      const next=Math.max(0,Math.min(snapshot.top,timeline.scrollHeight-timeline.clientHeight));
      if(timeline.scrollTop!==next)timeline.scrollTop=next;
      if(snapshot.fold && timeline.scrollLeft!==snapshot.left) timeline.scrollLeft=snapshot.left;
    }
    if (timeline && headers.current && headers.current.scrollTop !== timeline.scrollTop) headers.current.scrollTop = timeline.scrollTop;
    if (!snapshot.positions) return;
    for (const element of visualRows()) {
      const y = snapshot.positions.get(element);
      const key=element.dataset.sortRowId??element.dataset.sortTrackId;
      rowMotion.current.get(element)?.cancel(); rowMotion.current.delete(element);
      const options={duration:snapshot.fold?135:170,easing:'cubic-bezier(.2,.85,.32,1)'};
      const play=(frames:Keyframe[])=>{
        const animation=element.animate(frames,options);rowMotion.current.set(element,animation);
        animation.onfinish=()=>{if(rowMotion.current.get(element)===animation)rowMotion.current.delete(element);};
      };
      if (y===undefined) { if(snapshot.fold?.expanding)play([{opacity:.28},{opacity:1}]);continue; }
      const delta = y - element.getBoundingClientRect().top;
      if (Math.abs(delta) > 1) play([{transform:'translateY('+delta+'px)'},{transform:'translateY(0)'}]);
      else if (key===snapshot.fold?.id) play([{opacity:.7},{opacity:1}]);
    }
  }, [arrangedRows]);
  function toggleFolder(group:Folder,rowId:string) {
    animateNextReorder({id:rowId,expanding:group.collapsed});
    props.onArrangementTrackAction?.({type:'toggle',groupId:group.id});
  }
  function startTrackPointer(event: React.PointerEvent, track: Track) {
    suppressTrackClick.current = false;
    if (!props.onArrangementTrackAction || props.instrumentFilter || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !canArrangeGroup(track)) return;
    const target = event.target as HTMLElement;
    const row = arrangedRows.find(row => row.track.id === track.id);
    const wholeGroup = !!row?.folderSource;
    if (!wholeGroup && target.closest('button:not(.track-name-button),input,select,textarea,a,[role="slider"]')) return;

    const sources = wholeGroup ? [track.id] : arrangementMoveSources(project, track.id, selectedIds);
    dragTrack.current = {id:track.id,sources,rows:arrangedRows,wholeGroup,pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,moved:false};
  }
  function trackDropAt(x: number, y: number): DropRow | null {
    const d = dragTrack.current;
    const head = document.elementFromPoint(x,y)?.closest<HTMLElement>('.track-header[data-sort-row-id]');
    if (!d?.sources || d.rows !== arrangedRows || props.instrumentFilter || !head || !headers.current?.contains(head)) return null;
    const id = head.dataset.sortRowId;
    const source = arrangedRows.find(row => row.track.id === d.id), target = arrangedRows.find(row => row.track.id === id);
    if (!id || d.sources.includes(id) || !source || !target || target.track.parentTrackId) return null;
    if (target.folderSource && source.group && !d.wholeGroup) return null;
    if (source.group && (!d.wholeGroup && target.group?.id !== source.group.id || d.wholeGroup && target.group?.id === source.group.id)) return null;
    let marker = head, targetId = id;
    const box = head.getBoundingClientRect(), after = y >= box.top + box.height / 2;
    if (target.group && (!source.group || d.wholeGroup)) {
      const members = arrangedRows.filter(row => row.group?.id === target.group?.id);
      targetId = (after ? members.at(-1) : members[0])?.track.id ?? id;
      marker = Array.from(headers.current.querySelectorAll<HTMLElement>('[data-sort-row-id]')).find(el => el.dataset.sortRowId === targetId) ?? head;
    }
    return {id:marker.dataset.sortRowId ?? targetId,after};
  }
  function stopTrackPointer() {
    dragTrack.current = null; setDropRow(null); setDraggingTracks(null);
  }
  useEffect(() => {
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !dragTrack.current?.moved) return;
      event.preventDefault(); event.stopImmediatePropagation(); stopTrackPointer();
    }
    function reset() { stopTrackPointer(); }
    window.addEventListener('keydown',cancel,true); window.addEventListener('blur',reset);
    return () => { window.removeEventListener('keydown',cancel,true); window.removeEventListener('blur',reset); };
  }, []);
  function moveTrackPointer(event: React.PointerEvent) {
    const d = dragTrack.current; if (!d || d.pointerId !== event.pointerId) return;
    if (!event.buttons) { stopTrackPointer(); return; }
    if (!d.moved) {
      if (Math.hypot(event.clientX-d.startX,event.clientY-d.startY) < 6) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      d.moved = true; suppressTrackClick.current = true;
      if (!d.sources) props.onGestureMessage?.(SIBLING_TRACKS_ONLY);
      else setDraggingTracks(new Set(d.sources));
    }
    event.preventDefault();
    const next = trackDropAt(event.clientX,event.clientY);
    setDropRow(old => old?.id === next?.id && old?.after === next?.after ? old : next);
  }
  function endTrackPointer(event: React.PointerEvent) {
    const d = dragTrack.current; if (!d || d.pointerId !== event.pointerId) return;
    const target = d.moved ? trackDropAt(event.clientX,event.clientY) : null;
    stopTrackPointer();
    if (target && props.onArrangementTrackAction) {
      const from = arrangedRows.find(row=>row.track.id===d.id), to = arrangedRows.find(row=>row.track.id===target.id);
      if (!from || !to) return;
      animateNextReorder();
      props.onArrangementTrackAction({type:'move',source:from.folderSource?.id??d.id,target:to.folderSource?.id??target.id,after:target.after,wholeGroup:d.wholeGroup,
        ...(d.sources && d.sources.length > 1 ? {sources: d.sources} : {})});
    }
  }
  function moveByStep(id: string, direction: -1 | 1, wholeGroup: boolean) {
    if (!props.onArrangementTrackAction || props.instrumentFilter || dragTrack.current || groupGesture.current?.busy ||
        (props.getGestureOwner && props.getGestureOwner() !== props.gestureOwner)) return;
    const action = arrangementTrackStep(project, id, direction, wholeGroup, selectedIds);
    if (action) { animateNextReorder(); props.onArrangementTrackAction(action); }
    else if (!wholeGroup && !arrangementMoveSources(project, id, selectedIds)) props.onGestureMessage?.(SIBLING_TRACKS_ONLY);
  }
  function moveTrackByKey(event: React.KeyboardEvent, id: string, wholeGroup = false) {
    if (!props.onArrangementTrackAction || props.instrumentFilter || !['ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    moveByStep(id, event.key === 'ArrowUp' ? -1 : 1, wholeGroup);
  }
  const wheelGesture = useRef(new TrackHeaderWheel());
  const headerWheel = useRef<(event: WheelEvent) => boolean>(() => false);
  headerWheel.current = event => {
    const wheel = wheelGesture.current;
    const el = event.target as HTMLElement | null;
    const row = el?.closest<HTMLElement>('[data-sort-row-id]');
    if (!event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || !row || !headers.current?.contains(row) ||
        el?.closest('input,textarea,select,button:not(.track-name-button,.track-group-label),[role="slider"]')) {
      wheel.reset(); return false;
    }
    if (props.instrumentFilter || !props.onArrangementTrackAction) { wheel.reset(); return false; }
    const next = wheel.next(row.dataset.sortRowId!, event);
    if (next) {
      const source = arrangedRows.find(r => r.track.id === next.id);
      if (source) moveByStep(source.folderSource?.id ?? source.track.id, next.direction, !!source.folderSource);
    }
    return true;
  };
  useEffect(() => { wheelGesture.current.reset(); }, [project.id, props.instrumentFilter]);
  const insertionClass = (id:string) => dropRow?.id === id ? (dropRow.after ? 'track-drop-after' : 'track-drop-before') : '';
  const trackNumbers = useMemo(() => new Map(project.tracks.map((track, index) => [track.id, index + 1])), [project.tracks]);
  const previewIndexes = useRef<ArrangementNoteCache | null>(null);
  if (!previewIndexes.current) previewIndexes.current = new ArrangementNoteCache();
  const indexes = useMemo(() => { previewIndexes.current!.update(project.patterns); return previewIndexes.current!; }, [project.patterns]);
  const patternsById = useMemo(() => new Map(project.patterns.map(pattern => [pattern.id, pattern])), [project.patterns]);
  const instrumentsById = useMemo(() => new Map(project.instruments.map(instrument => [instrument.id, instrument])), [project.instruments]);
  const regionsByTrack = useMemo(() => {
    const grouped = new Map<string, Region[]>();
    for (const region of project.regions) {
      const lane = grouped.get(region.trackId);
      if (lane) lane.push(region); else grouped.set(region.trackId, [region]);
    }
    return grouped;
  }, [project.regions]);
  const midiByFolder = useMemo(()=>{
    const result=new Map<string,Parameters<typeof folderMidiGeometry>[0]>();
    for(const row of arrangedRows)if(row.folderSource&&row.group){
      result.set(row.group.id,row.group.trackIds.flatMap(id=>(regionsByTrack.get(id)??[]).flatMap(region=>{
        const pattern=patternsById.get(region.patternId), index=indexes.get(region.patternId);
        return pattern&&index?[{region,pattern,index}]:[];
      })));
    }
    return result;
  },[arrangedRows,regionsByTrack,patternsById,indexes]);
  const menuDeleteCheck=useMemo(()=>trackMenu&&!trackMenu.folderId?inspectTrackDelete(project,trackMenu.id,new Set(visibleTracks.map(t=>t.id))):undefined,[project,trackMenu?.id,visibleTracks]);
  const referenceAsset = project.assets.find(asset => asset.id === project.reference?.assetId), referenceHeight = (referenceAsset ? 52 : 0) + (props.showChordTrack ? 44 : 0);
  const [previewExtent, setPreviewExtent] = useState<{ owner: object; end: number } | null>(null);
  const [trackDrop, setTrackDrop] = useState<{ owner: object; trackId?: string; blocked: boolean } | null>(null);
  const [groupPreview, setGroupPreview] = useState<ArrangementGroupPreview | null>(null);
  const onTrackDropPreview = (owner: object, trackId?: string, blocked?: boolean) => setTrackDrop(previous => blocked === undefined
    ? previous?.owner === owner ? null : previous
    : previous?.owner === owner && previous.trackId === trackId && previous.blocked === blocked ? previous : { owner, trackId, blocked });
  const onPreviewExtent = (owner: object, endTick?: number) => setPreviewExtent(previous => endTick === undefined
    ? previous?.owner === owner ? null : previous
    : previous?.owner === owner && previous.end === endTick ? previous : { owner, end: endTick });
  const structureEnd=Math.max((project.sections??[]).reduce((v,s)=>Math.max(v,s.start+s.length),0),(project.markers??[]).reduce((v,m)=>Math.max(v,m.tick),0));
  const lastEvent = project.timeSignatures.reduce((last, event) => Math.max(last, event.tick), project.tempos.reduce((last, event) => Math.max(last, event.tick), Math.max(end, project.chordTrack?.at(-1)?.end ?? 0, structureEnd, previewExtent?.end ?? 0, props.cycleRange?.end ?? 0)));
  const extent = meter.at(meter.at(lastEvent).barEnd).barEnd;
  const scroll = useRef<HTMLDivElement>(null), headers = useRef<HTMLDivElement>(null);
  const trackHeaders = useRef<HTMLDivElement>(null);
  const chordLane = useRef<HTMLDivElement>(null);
  const acceptsChordDrop = (x: number, y: number) => !!current.current.onMidiChordAction
    && !!chordLane.current?.contains(document.elementFromPoint(x, y));
  const ruler = useRef<HTMLDivElement>(null), rulerDrag = useRef<{ pointer: number; x: number; originX: number; anchor: number; kind: 'seek' | 'cycle'; project: Project; meter: MeterMap; scale: number; step: number; owner?: object; stop: () => void } | null>(null), rulerAnimation = useRef(0);
  const [cyclePreview, setCyclePreview] = useState<{ start: number; end: number }>();
  const cycleBand = useRef<HTMLElement>(null);
  const [fileDragOver, setFileDragOver] = useState(false);
  const current = useRef(props); current.current = props;
  const [viewport, setViewport] = useState({ left: 0, top: 0, width: 900, height: 230, direction: 0 });
  const syncViewport = () => {
    const element = scroll.current;
    // A hidden workspace has a zero-sized layout. Retain the last visible paint.
    if (!element?.clientWidth) return;
    if (headers.current && headers.current.scrollTop !== element.scrollTop) headers.current.scrollTop = element.scrollTop;
    const { scrollLeft: left, scrollTop: top, clientWidth: width, clientHeight: height } = element;
    setViewport(value => value.left === left && value.top === top && value.width === width && value.height === height
      ? value : { left, top, width, height, direction: Math.sign(left - value.left) || value.direction });
  };
  // Virtual canvases must not keep a removed / shortened far-away clip scrollable.
  const width = Math.max(700, extent * scale), left = Math.min(viewport.left, Math.max(0, width - viewport.width));
  useLayoutEffect(() => {
    const element = scroll.current!;
    const measure = () => syncViewport();
    const observer = new ResizeObserver(measure); observer.observe(element); measure(); return () => observer.disconnect();
  }, []);
  // Track controls replace track objects without moving any visible row.
  const visibleTrackOrder = useMemo(() => JSON.stringify(visibleTracks.map(track => track.id)), [visibleTracks]);
  const visibleTrackCount = visibleTracks.length;
  const selectedTrackIndex = useMemo(() => visibleTracks.findIndex(track => track.id === props.selectedTrack), [visibleTracks, props.selectedTrack]);
  const lastTrackNavigation = useRef<{
    projectId:string; selectedId:string; filter?:string; order:string;
    groups:Project['arrangementTrackGroups']; referenceHeight:number; height:number; mixer:boolean;
  } | null>(null);
  const mixerAnchor = useRef<{ top:number; height:number } | null>(null);
  useLayoutEffect(() => {
    const element = scroll.current, previous = lastTrackNavigation.current;
    if (!element || !element.clientWidth) {
      mixerAnchor.current = null;
      if (previous) previous.mixer = !!props.showMixer;
      return;
    }
    const navigation = {
      projectId: project.id, selectedId: props.selectedTrack, filter: props.instrumentFilter,
      order: visibleTrackOrder, groups: project.arrangementTrackGroups, referenceHeight,
      height: element.clientHeight, mixer: !!props.showMixer,
    };
    const reveal = previous?.projectId !== navigation.projectId || previous.selectedId !== navigation.selectedId || previous.filter !== navigation.filter;
    lastTrackNavigation.current = navigation;
    const maximum = Math.max(0, 26 + referenceHeight + visibleTrackCount * 52 - element.clientHeight);
    let top = Math.max(0, Math.min(element.scrollTop, maximum));
    const start = 26 + referenceHeight + selectedTrackIndex * 52, end = start + 52;
    // The split panel remeasures before paint. The child viewport observer
    // reports the resulting height separately, so save the previous bounds.
    if (!previous || !navigation.mixer || reveal || dragTrack.current || selectedTrackIndex < 0 ||
        previous.order !== visibleTrackOrder || previous.groups !== navigation.groups ||
        previous.referenceHeight !== referenceHeight || arrangedRows[selectedTrackIndex].folderSource) {
      mixerAnchor.current = null;
    } else if (!previous.mixer && start >= top + 26 && end <= top + previous.height) {
      const anchor = mixerAnchor.current = { top, height: previous.height };
      // No shrink (e.g. a minimum-size panel): do not arm a later user resize.
      window.requestAnimationFrame(() => {
        if (mixerAnchor.current === anchor && element.clientHeight >= anchor.height) mixerAnchor.current = null;
      });
    }
    const anchor = mixerAnchor.current;
    if (anchor && (top !== anchor.top || navigation.height < anchor.height)) {
      mixerAnchor.current = null;
      if (top === anchor.top && navigation.height >= 78) top = Math.max(top, end - navigation.height);
    }
    // Reordering or folding can change row index without changing which track the
    // user selected. Clamp/synchronize those layout updates without navigating.
    if (reveal && selectedTrackIndex >= 0 && element.clientHeight > 26) {
      if (start < top + 26) top = start - 26;
      else if (end > top + element.clientHeight) top = end - element.clientHeight;
    }
    top = Math.max(0, Math.min(top, maximum));
    if (element.scrollTop !== top) element.scrollTop = top;
    syncViewport();
  }, [project.id, props.selectedTrack, props.instrumentFilter, visibleTrackOrder, visibleTrackCount, selectedTrackIndex, referenceHeight, viewport.height, props.showMixer, project.arrangementTrackGroups]);
  useEffect(() => {
    const element = trackHeaders.current; if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      if (!scroll.current || event.ctrlKey) return;
      event.preventDefault(); event.stopPropagation();
      if (headerWheel.current(event)) return;
      scroll.current.scrollTop += event.deltaY;
      syncViewport();
    };
    const reset = () => wheelGesture.current.reset();
    const onRelease = (event: KeyboardEvent) => { if (event.key === 'Shift') reset(); };
    element.addEventListener('wheel', handleWheel, { passive: false });
    element.addEventListener('pointerleave', reset);
    window.addEventListener('keyup', onRelease);
    return () => {
      element.removeEventListener('wheel', handleWheel);
      element.removeEventListener('pointerleave', reset);
      window.removeEventListener('keyup', onRelease);
    };
  }, []);
  // Explicit search is distinct from passive re-layout. It may target the
  // same track after a manual scroll. Wait until the timeline becomes visible,
  // reveal just the destination vertically, and discard stale drag sources.
  useLayoutEffect(()=>{
    const request=props.trackJump;
    if(!request) return;
    const frame=requestAnimationFrame(()=>{
      const latest=current.current;
      if(latest.trackJump!==request) return;
      const element=scroll.current;
      if(element?.clientWidth && latest.selectedTrack===request.id && selectableById.has(request.id)) {
        const header=Array.from(headers.current?.querySelectorAll<HTMLElement>('[data-track-id]')??[])
          .find(row=>row.dataset.trackId===request.id);
        if(header) {
          const bounds=element.getBoundingClientRect();
          const row=header.getBoundingClientRect();
          const top=bounds.top+element.clientTop+26, bottom=bounds.top+element.clientTop+element.clientHeight;
          if(row.top<top) element.scrollTop-=Math.ceil(top-row.top);
          else if(row.bottom>bottom) element.scrollTop+=Math.ceil(row.bottom-bottom);
          syncViewport();
          setMarkedTracks([request.id]); selectionAnchor.current=request.id;
          element.closest<HTMLElement>('[data-editor-area="arrangement"]')?.focus({preventScroll:true});
        }
      }
      latest.onTrackLocated?.(request);
    });
    return ()=>cancelAnimationFrame(frame);
  },[props.trackJump,selectableById]);
  const marks = useMemo(() => meter.grid(left / scale, (left + viewport.width) / scale, scale), [meter, left, viewport.width, scale]);
  const step = props.snap ? project.ppq * 4 / props.snap : 1;
  const chordGesture = useChordGroupGesture({ project, meter, scale, step, lane: chordLane, scroll,
    owner: props.gestureOwner, getOwner: props.getGestureOwner, onCommit: props.onEditChordGroup, onExtent: onPreviewExtent });
  const selectedRegionIds = props.selectedRegions ?? new Set(props.selectedRegion ? [props.selectedRegion] : []);
  const groupContext = useRef<ArrangementGestureContext>({ project, tracks: visibleTracks, selected: selectedRegionIds, primary: props.selectedRegion,
    scale, meter, step, trackTop: 26 + referenceHeight, scroll: scroll.current, owner: props.gestureOwner, liveOwner: props.getGestureOwner, preset: props.preset, copyAllowed: !!props.onRegionGroupCopy });
  groupContext.current = { project, tracks: visibleTracks, selected: selectedRegionIds, primary: props.selectedRegion, scale, meter, step,
    trackTop: 26 + referenceHeight, scroll: scroll.current, owner: props.gestureOwner, liveOwner: props.getGestureOwner, preset: props.preset, copyAllowed: !!props.onRegionGroupCopy };
  const groupGesture = useRef<ArrangementGroupGesture | null>(null);
  if (!groupGesture.current) groupGesture.current = new ArrangementGroupGesture({
    read: () => ({ ...groupContext.current, scroll: scroll.current }),
    publish: (preview, owner) => {
      setGroupPreview(previous => preview ?? (previous?.owner === owner ? null : previous));
      onPreviewExtent(owner, preview?.end);
    },
    select: (ids, primary) => current.current.onRegionSelection?.(ids, primary),
    commit: changes => current.current.onRegionGroupChange?.(changes),
    copy: changes => current.current.onRegionGroupCopy?.(changes),
    acceptsChordDrop,
    dropChords: (region, ids) => current.current.onMidiChordAction?.(region, 'drop-chords', ids),
    message: message => current.current.onGestureMessage?.(message),
  });
  useLayoutEffect(() => { groupGesture.current!.refresh(); });
  useEffect(() => () => groupGesture.current!.cancel(false), []);
  const beginMarquee = (event: React.PointerEvent<HTMLDivElement>, clickedRegion?: Region) => {
    if (event.button !== 0 || !props.onRegionSelection) return;
    event.preventDefault(); event.stopPropagation(); props.onFocus(); groupGesture.current!.startMarquee(event, clickedRegion);
  };
  const toggleRegion = (region: Region) => {
    const ids = new Set(selectedRegionIds); if (ids.has(region.id)) ids.delete(region.id); else ids.add(region.id);
    const primary = ids.has(region.id) ? region.id : ids.has(props.selectedRegion) ? props.selectedRegion : project.regions.find(item => ids.has(item.id))?.id;
    props.onRegionSelection?.(ids, primary);
  };
  const shownSelection = groupPreview?.kind === 'select' ? groupPreview.selected : selectedRegionIds;
  const dropTarget = groupPreview?.kind === 'move' ? { trackId: groupPreview.target, blocked: groupPreview.blocked } : trackDrop;
  const seekRuler = (clientX: number) => {
    if (!ruler.current) return;
    const p = current.current, pixels = p.zoom / p.project.ppq;
    p.onSeek(Math.max(0, p.meter.snap((clientX - ruler.current.getBoundingClientRect().left) / pixels, p.snap ? p.project.ppq * 4 / p.snap : 1)));
  };
  const rulerTick = (clientX: number) => {
    const p = current.current, pixels = p.zoom / p.project.ppq;
    return Math.min(1e12, Math.max(0, p.meter.snap((clientX - ruler.current!.getBoundingClientRect().left) / pixels, p.snap ? p.project.ppq * 4 / p.snap : 1)));
  };
  const rulerValid = (active: NonNullable<typeof rulerDrag.current>) => {
    const p = current.current;
    return p.project === active.project && p.meter === active.meter && p.zoom / p.project.ppq === active.scale && (p.snap ? p.project.ppq * 4 / p.snap : 1) === active.step
      && p.gestureOwner === active.owner && (!p.getGestureOwner || p.getGestureOwner() === active.owner);
  };
  const updateRuler = (clientX: number) => {
    const active = rulerDrag.current; if (!active) return;
    if (!rulerValid(active)) { finishRuler(); return; }
    if (active.kind === 'seek') seekRuler(clientX);
    else { const tick = rulerTick(clientX), start = Math.min(active.anchor, tick, 1e12 - 1); setCyclePreview({ start, end: Math.min(1e12, Math.max(start + 1, active.anchor, tick)) }); }
  };
  const animateRuler = () => {
    rulerAnimation.current = 0;
    const active = rulerDrag.current, element = scroll.current;
    if (!active || !element) return;
    const bounds = element.getBoundingClientRect(), distance = active.x < bounds.left + 24 ? -Math.min(18, (bounds.left + 24 - active.x) * .45) : active.x > bounds.right - 24 ? Math.min(18, (active.x - bounds.right + 24) * .45) : 0;
    if (distance) { const previous = element.scrollLeft; element.scrollLeft += distance; if (element.scrollLeft !== previous) updateRuler(active.x); }
    rulerAnimation.current = requestAnimationFrame(animateRuler);
  };
  const finishRuler = () => { const active = rulerDrag.current; rulerDrag.current = null; setCyclePreview(undefined); cancelAnimationFrame(rulerAnimation.current); rulerAnimation.current = 0; active?.stop(); };
  useLayoutEffect(() => { const active = rulerDrag.current; if (active && !rulerValid(active)) finishRuler(); });
  useEffect(() => () => { const active = rulerDrag.current; rulerDrag.current = null; cancelAnimationFrame(rulerAnimation.current); active?.stop(); }, []);
  const displayedCycle = cyclePreview ?? props.cycleRange;
  async function copyAgentTarget(target: AgentTarget) {
    setTrackMenu(undefined);
    setRegionMenu(undefined);
    setAudioMenu(undefined);
    const text = current.current.project === project && formatAgentTarget(project, target);
    if (!text) {
      props.onGestureMessage?.('编辑目标已变化，请重新右键选择');
      return;
    }
    try {
      if (window.desktop?.copyAgentTarget) await window.desktop.copyAgentTarget(text);
      else await navigator.clipboard.writeText(text);
      props.onGestureMessage?.('已复制 Agent 编辑位置，可粘贴到对话中');
    } catch {
      props.onGestureMessage?.('无法写入剪贴板，请检查剪贴板权限后重试');
    }
  }
  function agentTargetItem(target: AgentTarget) {
    return <button role="menuitem" type="button" className="agent-copy-target"
      title="复制工程与目标 ID，粘贴到 Agent 对话中" onClick={() => void copyAgentTarget(target)}>
      <Crosshair size={14} aria-hidden="true" />复制 Agent 编辑位置
    </button>;
  }
  const dropFiles = props.onFilesDrop ?? props.onAudioDrop;
  return <div className="arrangement" data-file-drag-over={fileDragOver || undefined} onDragOver={event => {
    if (!dropFiles || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    if ((event.target as Element).closest('[data-folder-row]')) { event.dataTransfer.dropEffect = 'none'; setFileDragOver(false); return; }
    event.dataTransfer.dropEffect = 'copy';
    setFileDragOver(true);
  }} onDragLeave={event => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFileDragOver(false);
  }} onDrop={event => {
    setFileDragOver(false);
    const files = Array.from(event.dataTransfer.files);
    if (!dropFiles || !files.length) return;
    event.preventDefault();
    event.stopPropagation();
    if ((event.target as Element).closest('[data-folder-row]')) return;
    const timeline = scroll.current, bounds = timeline?.getBoundingClientRect();
    const tick = timeline && bounds && event.clientX >= bounds.left && event.clientX <= bounds.right
      ? Math.max(0, meter.snap((event.clientX - bounds.left + timeline.scrollLeft) / scale, step))
      : props.playhead;
    const track = (event.target as Element).closest('[data-track-id]');
    dropFiles(files, tick, track?.getAttribute('data-track-id') ?? undefined);
  }} tabIndex={0} role="region" aria-label="编曲区" onFocus={props.onFocus} onPointerDownCapture={e => {
    if(e.button!==0)return;
    props.onFocus();
    // Keep native controls focused, including controls that prevent pointer defaults.
    // Empty lanes, regions and the ruler transfer focus away from inspector inputs.
    const control = (e.target as Element).closest<HTMLElement>('button,input,select,textarea,a[href],[contenteditable]:not([contenteditable="false"]),[tabindex]');
    (control ?? e.currentTarget).focus({ preventScroll: true });
  }}>
    <div className="track-headers" ref={trackHeaders}>
      <div className="track-caption">
        <span>轨道</span>
        <div className="track-caption-actions">
          <details className="track-caption-options" onToggle={event => { if (event.currentTarget.open) event.currentTarget.querySelector('button')?.focus(); }}
            onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) event.currentTarget.open=false; }}>
            <summary aria-label="添加轨道" title="添加轨道"><Plus size={15} /></summary>
            <div className="track-caption-popup" onKeyDown={event=>{
              if (event.key==='Escape') {const menu=event.currentTarget.closest('details'); if(menu){menu.open=false;menu.querySelector('summary')?.focus();} event.preventDefault();event.stopPropagation();}
              if (event.key==='ArrowDown'||event.key==='ArrowUp') {
                event.preventDefault();event.stopPropagation();const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')],i=buttons.indexOf(event.target as HTMLButtonElement);
                buttons[(i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
              }
            }}>
              <button type="button" onClick={event=>{const menu=event.currentTarget.closest('details');if(menu)menu.open=false;props.onAddTrack();}}>普通音符轨</button>
              {props.onAddDrumTrack && <button type="button" onClick={event=>{const menu=event.currentTarget.closest('details');if(menu)menu.open=false;props.onAddDrumTrack?.();}}>添加鼓组轨</button>}
              {props.onImportAudio && <button type="button" onClick={event=>{const menu=event.currentTarget.closest('details');if(menu)menu.open=false;props.onImportAudio?.('');}}>导入音频</button>}
              <hr />
              <button type="button" aria-pressed={!!props.showChordTrack} onClick={event=>{const menu=event.currentTarget.closest('details');if(menu){menu.open=false;menu.querySelector('summary')?.focus();}props.onToggleChordTrack?.();}}>{props.showChordTrack ? '隐藏和弦轨' : '显示和弦轨'}</button>
            </div>
          </details>
        </div>
      </div>
      <div className="track-header-list" ref={headers} onPointerMove={moveTrackPointer} onPointerUp={endTrackPointer}
        onPointerCancel={stopTrackPointer} onLostPointerCapture={stopTrackPointer}
        onClickCapture={event => { if (suppressTrackClick.current) { suppressTrackClick.current=false; event.preventDefault(); event.stopPropagation(); } }} style={{ maxHeight: Math.max(0, viewport.height - 26) }}>{props.showChordTrack && <div className="chord-track-header"><span>全局 · 和弦</span>
        <button type="button" aria-label="在播放头添加和弦" title="在播放头添加和弦" disabled={!props.onCreateGlobalChord} onClick={() => props.onCreateGlobalChord?.()}><Plus size={14} /></button>
      </div>}{referenceAsset && project.reference && <ReferenceHeader name={referenceAsset.name} reference={project.reference} ppq={project.ppq} contextKey={project.id} gestureOwner={props.gestureOwner} getGestureOwner={props.getGestureOwner} onNumberPending={props.onNumberPending} onChange={props.onReferenceChange} onRemove={props.onReferenceRemove} />}{arrangedRows.map(({ track, group, folderSource, depth }) => folderSource && group ? <div className={`track-header arrangement-folder-header ${insertionClass(track.id)} ${draggingTracks?.has(track.id)?'track-sort-source':''}`}
        key={track.id} data-folder-row data-sort-row-id={track.id} data-testid="track-folder-header"
        onPointerDown={e=>{ if(e.button===2)e.preventDefault();else startTrackPointer(e,track); }}
        onContextMenu={e=>{ e.preventDefault();e.stopPropagation();setAudioMenu(undefined);setRegionMenu(undefined);setTrackMenu({id:track.id,folderId:group.id,x:Math.max(4,Math.min(e.clientX,window.innerWidth-265)),y:Math.max(4,Math.min(e.clientY,window.innerHeight-200)),owner:project}); }}>
        <button type="button" className="track-group-label" title={group.name+' · 拖动、↑↓ 或 Shift + 滚轮移动整组'} aria-expanded={!group.collapsed}
          aria-label={(group.collapsed?'展开分组 ':'折叠分组 ')+group.name} onClick={()=>toggleFolder(group,track.id)}
          onKeyDown={e=>{
            if ((e.ctrlKey||e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase()==='g') {
              e.preventDefault();e.stopPropagation();if(!e.repeat)props.onArrangementTrackAction?.({type:'ungroup',groupId:group.id});return;
            }
            if (e.key==='ContextMenu'||e.shiftKey&&e.key==='F10') {
              e.preventDefault();e.stopPropagation();const r=e.currentTarget.getBoundingClientRect();setTrackMenu({id:track.id,folderId:group.id,x:r.left,y:r.bottom,owner:project});return;
            }
            moveTrackByKey(e,folderSource.id,true);
          }}>
          <span className="folder-arrow" aria-hidden="true">{group.collapsed?'▸':'▾'}</span>
          <svg width="18" height="16" viewBox="0 0 18 16" aria-hidden="true"><path d="M1.5 3.1h5.2l1.5 2h8.3v8.6h-15z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>
          <strong>{group.name}</strong><small>{group.trackIds.length} 轨</small>
        </button>
      </div> : <div className={`track-header ${props.selectedTrack === track.id ? 'active' : ''} ${depth ? 'arrangement-child-header' : ''} ${insertionClass(track.id)} ${markedSet.has(track.id) ? 'selection-track' : ''} ${draggingTracks?.has(track.id) ? 'track-sort-source' : ''}`} role="group" aria-label={`轨道 ${trackNumbers.get(track.id)} · ${track.name}`} key={track.id} data-testid="track-header" data-track-id={track.id} data-sort-row-id={track.id}
        data-track-keyboard-delete={props.selectedTrack===track.id&&selectedIds.length===1&&selectedIds[0]===track.id ? 'true':undefined} style={{ '--track-color': track.color, '--stack-indent': `${audioTrackParents(project.tracks, track).length * 7}px` } as React.CSSProperties} title="单击选轨，Ctrl / Command 加减选择，Shift 连选；拖动、↑↓ 或 Shift + 滚轮移动所选同级轨道" tabIndex={0}
      onPointerDown={e=>{ if(e.button===2) e.preventDefault(); else startTrackPointer(e,track); }}
      onContextMenu={e=>{ e.preventDefault(); e.stopPropagation(); if (!selectedIds.includes(track.id)) selectHeader(track); showTrackMenu(track,e.clientX,e.clientY); }} onKeyDown={e=>{
        if((e.key==='Delete'||e.key==='Backspace')&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey){
          e.preventDefault();e.stopPropagation();
          const nameOrRow=e.target===e.currentTarget||(e.target as HTMLElement).classList.contains('track-name-button');
          if(!e.repeat&&nameOrRow&&props.selectedTrack===track.id&&selectedIds.length===1&&selectedIds[0]===track.id)props.onTrackDelete?.(track.id);
          return;
        }
        const target=e.target as HTMLElement;
        if(e.target!==e.currentTarget && !target.matches('.track-name-button,.track-group-label'))return;
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'g' && props.onArrangementTrackAction) {
          if (!e.shiftKey && canGroupSelection) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) groupMarkedTracks(); }
          else if (e.shiftKey && group && selectedIds.every(id=>group.trackIds.includes(id))) {
            e.preventDefault(); e.stopPropagation(); if (!e.repeat) props.onArrangementTrackAction({type:'ungroup',groupId:group.id});
          }
          return;
        }
        if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();e.stopPropagation();if (!selectedIds.includes(track.id)) selectHeader(track);const b=e.currentTarget.getBoundingClientRect();showTrackMenu(track,b.left,b.bottom);}
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') moveTrackByKey(e,track.id);
        else if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectHeader(track,e); }

      }} onClick={e => {selectHeader(track,e);if(e.target===e.currentTarget)e.currentTarget.focus();}} onDoubleClick={event => {
        const control = (event.target as Element).closest('button,input,select,textarea,a,[role="slider"]');
        if (control && !control.classList.contains('track-name-button')) return;
        if (!track.drumPresetId || track.locked) return;
        event.preventDefault(); event.stopPropagation(); props.onTrackOpen?.(track);
      }}>
        <span className="track-number" title="点按编号，保留多选并切换当前轨道" onClick={e=>{
          if (selectedIds.length > 1 && markedSet.has(track.id) && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
            e.stopPropagation(); props.onTrack(track); e.currentTarget.parentElement?.focus({preventScroll:true});
          }
        }}>{String(trackNumbers.get(track.id)).padStart(2, '0')}</span><span className="track-color" />{track.kind==='audio'?<span className="audio-track-icon" title={track.audioGroup?'分轨汇总组':'音频轨道'}>{track.audioGroup?<button aria-label={track.audioGroup.collapsed?'展开分轨组':'折叠分轨组'} onClick={e=>{e.stopPropagation();props.onTrackChange(track.id,{audioGroup:{...track.audioGroup!,collapsed:!track.audioGroup!.collapsed}});}}>{track.audioGroup.collapsed?'▸':'▾'}</button>:'〰'}</span>:<InstrumentBlock instrumentId={track.instrumentId} size={24} />}<div className="track-info"><strong><button type="button" className="track-name-button" title={track.name} aria-label={`选择轨道 ${track.name}`} aria-pressed={props.selectedTrack === track.id} style={{ padding: 0, border: 0, borderRadius: 0, background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onClick={event => { event.stopPropagation(); selectHeader(track,event); }}>{track.name}</button></strong><div className="track-buttons"><button aria-pressed={track.muted} className={track.muted ? 'on' : ''} onClick={e => { e.stopPropagation(); props.onTrackChange(track.id, { muted: !track.muted }); }} title="静音">M</button><button aria-pressed={track.solo} className={track.solo ? 'solo on' : ''} onClick={e => { e.stopPropagation(); props.onTrackChange(track.id, { solo: !track.solo }); }} title="独奏">S</button><button aria-pressed={track.locked} className={track.locked ? 'on' : ''} onClick={e => { e.stopPropagation(); props.onTrackChange(track.id, { locked: !track.locked }); }} title="锁定"><LockSimple size={10} /></button><span>{track.kind==='audio'?(track.audioGroup?'分轨汇总':track.parentTrackId?'↳ 分轨子轨':'音频'):instrumentsById.get(track.instrumentId)?.name}</span></div></div>
        <div className="mini-meter"><i style={{ width: `${track.muted ? 0 : track.volume * 70}%`, background: track.color }} /></div>
      </div>)}</div>
    </div>
    <div className="arrangement-scroll" ref={scroll} onScroll={syncViewport}
      onPointerMove={event => groupGesture.current!.move(event)} onPointerUp={event => groupGesture.current!.end(event)}
      onPointerCancel={event => groupGesture.current!.pointerCancel(event.pointerId)} onLostPointerCapture={event => groupGesture.current!.pointerCancel(event.pointerId)}>
      <div className="arrangement-content" tabIndex={-1} onPointerDown={event => { if (event.target === event.currentTarget) beginMarquee(event); }} style={{ width, minWidth: '100%', height: visibleTracks.length * 52 + referenceHeight + 26 }}>
        <svg className="arrangement-grid" aria-hidden="true" style={{ left, width: viewport.width, maxWidth: `calc(100% - ${left}px)`, height: 'calc(100% - 26px)' }}>{marks.map(mark => <line key={mark.tick} className={mark.kind} x1={mark.tick * scale - left + .5} x2={mark.tick * scale - left + .5} y1="0" y2="100%" />)}</svg>
        <div className="arrangement-ruler" ref={ruler} aria-label="编曲时间标尺：下方拖动定位，上方拖动设置循环范围" title="上方拖动设置循环，右键点击循环范围清除；下方定位播放头；Esc 取消拖动"
          onContextMenu={e => {
            if (rulerDrag.current || !cycleBand.current || !props.onCycleClear) return;
            // Tick labels overlap the band. Hit-test its painted bounds without snapping.
            const { left, right, top, bottom } = cycleBand.current.getBoundingClientRect();
            if (e.clientX < left || e.clientX >= right || e.clientY < top || e.clientY >= bottom) return;
            e.preventDefault();
            e.stopPropagation();
            props.onCycleClear();
          }}
          onPointerDown={e => {
            if (e.button !== 0 || rulerDrag.current) return;
            e.preventDefault();
            const kind = props.onCycleChange && e.clientY - e.currentTarget.getBoundingClientRect().top < 10 ? 'cycle' : 'seek';
            const active = { pointer: e.pointerId, x: e.clientX, originX: e.clientX, anchor: rulerTick(e.clientX), kind: kind as 'seek' | 'cycle', project, meter, scale, step, owner: props.gestureOwner, stop: () => {} };
            rulerDrag.current = active;
            const stop = captureEditorPointer(e.currentTarget, e.pointerId, finishRuler);
            if (rulerDrag.current !== active) { stop(); return; }
            active.stop = stop; updateRuler(e.clientX); rulerAnimation.current = requestAnimationFrame(animateRuler);
          }}
          onPointerMove={e => { const active = rulerDrag.current; if (active?.pointer === e.pointerId) { active.x = e.clientX; updateRuler(e.clientX); } }}
          onPointerUp={e => {
            const active = rulerDrag.current; if (!active || active.pointer !== e.pointerId) return;
            if (!rulerValid(active)) { finishRuler(); return; }
            if (active.kind === 'seek') { updateRuler(e.clientX); finishRuler(); return; }
            if(Math.abs(e.clientX-active.originX)<4 || rulerTick(e.clientX)===active.anchor){const tick=rulerTick(e.clientX);finishRuler();if(rulerValid(active))current.current.onSeek(tick);return;}
            const tick = rulerTick(e.clientX), start = Math.min(active.anchor, tick, 1e12 - 1), range = { start, end: Math.min(1e12, Math.max(start + 1, active.anchor, tick)) };
            finishRuler(); if (rulerValid(active)) current.current.onCycleChange?.(range);
          }}
          onPointerCancel={e => { if (rulerDrag.current?.pointer === e.pointerId) finishRuler(); }} onLostPointerCapture={e => { if (rulerDrag.current?.pointer === e.pointerId) finishRuler(); }}>
          {project.sections?.filter(s=>(s.start+s.length)*scale>=left&&s.start*scale<=left+viewport.width).map(s=><b className="section-cue" key={s.id} style={{left:s.start*scale,width:s.length*scale,borderColor:s.color}} title={s.name}>{s.name}</b>)}
          {project.markers?.filter(m=>m.tick*scale>=left-100&&m.tick*scale<=left+viewport.width).map(m=><b className="marker-cue" key={m.id} style={{left:m.tick*scale,color:m.color}} title={m.name}>▾ {m.name}</b>)}
          {displayedCycle && <i ref={cycleBand} data-testid="arrangement-cycle-range" aria-label={`循环范围 ${meter.format(displayedCycle.start)} 至 ${meter.format(displayedCycle.end)}`} style={{ position: 'absolute', left: displayedCycle.start * scale, width: Math.max(1, (displayedCycle.end - displayedCycle.start) * scale), top: 0, height: 10, background: cyclePreview || props.cycleEnabled ? 'var(--accent)' : 'var(--fg-muted)', opacity: cyclePreview || props.cycleEnabled ? .9 : .5, border: '1px solid var(--accent-border)', pointerEvents: 'none' }} />}
          {marks.map(mark => <span key={mark.tick} className={mark.kind} data-tick={mark.tick} data-bar={mark.bar} title={mark.signature ? `${mark.label} · ${mark.signature}` : meter.format(mark.tick)} style={{ left: mark.tick * scale }}>{mark.kind === 'bar' ? mark.label : ''}{mark.signature && (meter.at(mark.tick).barEnd - mark.tick) * scale > 70 && <em className="meter-change">{mark.signature}</em>}</span>)}
        </div>
        {props.showChordTrack && <div ref={chordLane} className={`chord-track-lane${groupPreview?.chordDrop ? ' chord-drop-target' : ''}`} data-chord-track role="group" aria-label="全局和弦轨" tabIndex={-1}
          title="右键空白处创建和弦，或拖入音频或 MIDI 片段"
          onPointerMove={chordGesture.move} onPointerUp={chordGesture.end} onPointerCancel={chordGesture.cancel} onLostPointerCapture={chordGesture.cancel}
          onKeyDown={event => {
            if (isChordDeleteKey(event)) { event.preventDefault(); event.stopPropagation(); }
          }}
          onContextMenu={event => {
            if (!props.onCreateGlobalChord) return;
            event.preventDefault(); event.stopPropagation();
            const tick = Math.max(0, (event.clientX - event.currentTarget.getBoundingClientRect().left) / scale);
            showChordMenu({ tick: meter.barSnap(tick, 'floor') }, event.currentTarget, event.clientX, event.clientY);
          }}>
          {!project.chordTrack?.length && <span className="chord-track-hint">点按加号添加和弦，或拖入片段进行分析</span>}
          {project.chordTrack?.filter(group => group.end * scale >= left && group.start * scale <= left + viewport.width).map(group =>
            <div key={group.start} className="chord-track-group" aria-label={group.name} data-group-start={group.start}
              style={{ left: group.start * scale, width: (group.end - group.start) * scale, opacity: chordGesture.preview?.group === group && chordGesture.preview.edit !== 'copy' ? .35 : undefined }}>
              <button type="button" className="chord-track-grip" aria-label={`和弦组 ${group.name}`} title="拖动移动和弦组，Option 拖动复制，拖动两端裁剪"
                onFocus={() => props.onSelectGlobalChord?.()} onPointerDown={event => chordGesture.start(event, group)}>
                <span className="chord-group-edge" data-chord-group-edge="start" />
                {group.name}
                <span className="chord-group-edge" data-chord-group-edge="end" />
              </button>
              {group.chords.map(chord => <button type="button" className="chord-track-symbol" key={chord.start} title={`${chord.name} · ${meter.format(chord.start)} · 双击编辑`}
                aria-pressed={props.selectedGlobalChord?.groupStart === group.start && props.selectedGlobalChord.chordStart === chord.start}
                style={{ left: (chord.start - group.start) * scale, width: (chord.end - chord.start) * scale }}
                onFocus={() => props.onSelectGlobalChord?.({ groupStart: group.start, chordStart: chord.start })}
                onDoubleClick={() => props.onEditGlobalChord?.(group.start, chord.start)}
                onContextMenu={event => {
                  if (!props.onEditGlobalChord) return;
                  event.preventDefault(); event.stopPropagation();
                  showChordMenu({ groupStart: group.start, chordStart: chord.start }, event.currentTarget, event.clientX, event.clientY);
                }} onKeyDown={event => {
                  if (props.onDeleteGlobalChord && isChordDeleteKey(event)) {
                    event.preventDefault(); event.stopPropagation();
                    if (!event.repeat) {
                      chordLane.current?.focus({ preventScroll: true });
                      props.onDeleteGlobalChord(group.start, chord.start);
                    }
                    return;
                  }
                  if (!props.onEditGlobalChord || event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                  event.preventDefault(); event.stopPropagation();
                  const rect = event.currentTarget.getBoundingClientRect();
                  showChordMenu({ groupStart: group.start, chordStart: chord.start }, event.currentTarget, rect.left, rect.bottom);
                }}>{chord.name}</button>)}
            </div>
          )}
          {chordGesture.preview && (() => {
            const { group, edit, start, end } = chordGesture.preview;
            const moving = edit === 'move' || edit === 'copy', delta = moving ? start - group.start : 0;
            const chords = moving ? group.chords : group.trimSource?.chords ?? group.chords;
            return <div className="chord-track-group chord-group-preview" aria-hidden="true" data-chord-group-preview={edit}
              style={{ left: start * scale, width: (end - start) * scale }}>
              <span className="chord-track-grip">{group.name}</span>
              {chords.map(chord => {
                const left = Math.max(start, chord.start + delta), right = Math.min(end, chord.end + delta);
                return right > left && <span className="chord-track-symbol" key={chord.start}
                  style={{ left: (left - start) * scale, width: (right - left) * scale }}>{chord.name}</span>;
              })}
            </div>;
          })()}
        </div>}
        {referenceAsset && <ReferenceLane appearance={props.appearance} project={project} name={referenceAsset.name} peaks={props.referencePeaks} meter={meter} step={step} scale={scale} scroll={scroll} left={left} width={viewport.width} gestureOwner={props.gestureOwner} getGestureOwner={props.getGestureOwner} onPreviewExtent={onPreviewExtent} onChange={props.onReferenceChange} onSeek={props.onSeek} />}
        {arrangedRows.map(({track,group,folderSource}, index) => folderSource && group ?
          <div key={track.id} data-folder-row data-sort-track-id={track.id} data-testid="track-folder-lane" className={`arrangement-lane arrangement-folder-lane ${insertionClass(track.id)}`}
            aria-label={group.name+' · 只读 MIDI 汇总'} onPointerDown={event=>{if(event.target===event.currentTarget)beginMarquee(event);}}>
            {26+referenceHeight+(index+1)*52>viewport.top-52 && 26+referenceHeight+index*52<viewport.top+viewport.height+52 &&
              <FolderMidiSummary appearance={props.appearance} sources={midiByFolder.get(group.id)??[]} left={left} width={viewport.width} scale={scale} collapsed={group.collapsed}/>}
          </div>
          : <div data-sort-track-id={track.id} className={`arrangement-lane ${group && arrangedRows[index+1]?.group?.id !== group.id ? 'arrangement-folder-end' : ''} ${insertionClass(track.id)} ${track.muted ? 'muted' : ''}${dropTarget?.trackId === track.id ? dropTarget.blocked ? ' track-drop-blocked' : ' track-drop-target' : ''}`} tabIndex={-1} key={track.id} data-track-id={track.id} title="拖动空白框选片段；Shift 点击片段增减选择；Ctrl / Command 点击增减选择、拖动框选；双击空白创建片段" onContextMenu={event => {
            if (event.target !== event.currentTarget) return;
            event.preventDefault(); event.stopPropagation();
            const tick = Math.max(0, Math.round((event.clientX - event.currentTarget.getBoundingClientRect().left) / scale));
            showTrackMenu(track, event.clientX, event.clientY, tick);
          }} onPointerDown={event => { if (event.target === event.currentTarget) beginMarquee(event); }} onDoubleClick={e => { if (e.target !== e.currentTarget || track.locked || track.kind==='audio') return; const bounds = e.currentTarget.getBoundingClientRect(); props.onCreateRegion(track.id, meter.barSnap((e.clientX - bounds.left) / scale, 'floor')); }}>
          {(project.audioClips??[]).filter(c=>c.trackId===track.id).map(clip=><AudioRegion key={clip.id} project={project} clip={clip} scale={scale} viewportLeft={left} viewportWidth={viewport.width} meter={meter} step={step} selected={props.selectedAudioClips?.has(clip.id)} peaks={props.audioPeaks?.[clip.assetId]} onSelect={additive=>{if(!props.onAudioSelect){props.onTrack(track);return;}const ids=new Set(additive?props.selectedAudioClips:[]);if(additive&&ids.has(clip.id))ids.delete(clip.id);else ids.add(clip.id);props.onAudioSelect(ids,ids.has(clip.id)?clip.id:ids.values().next().value);}} onMove={(id,start,target)=>props.onAudioMove?.(id,start,target)} onTrim={props.onAudioTrim} onChordDrop={props.onAudioAction ? () => props.onAudioAction?.(clip,'drop-chords') : undefined} onMenu={showAudioMenu}/>)}
          {(regionsByTrack.get(track.id) ?? []).map(region => {
            const pattern = patternsById.get(region.patternId); if (!pattern) return null;
            const laneTop = 26 + referenceHeight + index * 52;
            return <RegionClip key={region.id} appearance={props.appearance} pattern={pattern} region={region} track={track} tracks={visibleTracks} trackTop={26 + referenceHeight} scale={scale} meter={meter} step={step} selected={shownSelection.has(region.id)} selectedRegions={selectedRegionIds}
              preset={props.preset} onCopy={props.onRegionGroupCopy} onContextMenu={showRegionMenu}
              onChordDrop={(item, x, y) => {
                if (!acceptsChordDrop(x, y)) return false;
                props.onMidiChordAction?.(item, 'drop-chords', new Set([item.id]));
                return true;
              }} externalPreview={groupPreview?.regions?.get(region.id)} externalLabel={groupPreview?.kind === 'move' && region.id === props.selectedRegion ? groupPreview.message ?? `移动 ${selectedRegionIds.size} 个片段` : undefined}
              isGroupGestureActive={() => groupGesture.current!.busy} onMarqueeStart={props.onRegionSelection ? beginMarquee : undefined}
              onToggleSelect={props.onRegionSelection ? toggleRegion : undefined} onSelectOnly={props.onRegionSelection ? region => props.onRegionSelection!(new Set([region.id]), region.id) : undefined}
              onGroupMoveStart={props.onRegionGroupChange ? (event, region) => groupGesture.current!.startMove(event, region) : undefined}
              scroll={scroll} left={left} viewportWidth={viewport.width} scrollDirection={viewport.direction}
              visibleLane={laneTop + 48 > viewport.top - 52 && laneTop + 4 < viewport.top + viewport.height + 52} indexes={indexes} gestureOwner={props.gestureOwner} getGestureOwner={props.getGestureOwner} onPreviewExtent={onPreviewExtent} onTrackDropPreview={onTrackDropPreview} onSelect={props.onSelect} onFocus={props.onFocus} onRegionChange={props.onRegionChange} onTrimRegion={props.onTrimRegion} />;
          })}
        </div>)}
        {props.placement && <ClipPlacementOutline pending={props.placement} project={project} tracks={visibleTracks} trackTop={26 + referenceHeight} scale={scale} />}
        {groupPreview?.box && <div className="arrangement-decoration-window" aria-hidden="true">
          <div className="arrangement-selection-box" data-testid="region-marquee" style={groupPreview.box} />
        </div>}
        {groupPreview?.message && <div className="arrangement-group-status" role="status">{groupPreview.message}</div>}
        <div className="arrangement-playhead" style={{ left: props.playhead * scale }}><i /></div>
        {(!visibleTracks.length || (!project.regions.length && !project.audioClips?.length)) && <div className="arrangement-decoration-window">
          {!project.tracks.length && !props.instrumentFilter
            ? <div className="audio-drop-zone" role="status" style={{ top: 26 + referenceHeight + 16 }} data-testid="audio-drop-zone">拖入音频或点击「+」新建轨道 <span>{ARRANGEMENT_AUDIO_FORMAT_LABEL}</span></div>
            : !visibleTracks.length
              ? <div className="arrangement-empty" role="status" style={{ top: 26 + referenceHeight + 16 }}>没有使用所选音色的轨道</div>
              : <div className="arrangement-empty">双击轨道空白处创建片段</div>}
        </div>}
      </div>
    </div>
    {trackMenu && (()=>{
      if (trackMenu.folderId) {
        const group=arrangementGroupMembers(project).find(g=>g.id===trackMenu.folderId);
        if (!group || !props.onArrangementTrackAction) return null;
        return <div ref={trackMenuElement} tabIndex={-1} role="menu" aria-label={group.name+' 分组菜单'} className="audio-region-menu context-menu track-context-menu"
          style={{'--context-x':trackMenu.x+'px','--context-y':trackMenu.y+'px'} as CSSProperties}
          onContextMenu={event=>event.preventDefault()} onPointerDown={e=>e.stopPropagation()}
          onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape'){e.preventDefault();closeTrackMenu();}else if(e.key==='Tab')setTrackMenu(undefined);}}>
          <strong>{group.name}</strong>
          <label className="track-group-name-editor">分组名称 <input aria-label="分组名称" defaultValue={group.name} maxLength={100} onKeyDown={e=>{
            if(e.key!=='Enter')return;e.preventDefault();const name=e.currentTarget.value;setTrackMenu(undefined);props.onArrangementTrackAction?.({type:'rename',groupId:group.id,name});
          }} /></label>
          <button role="menuitem" onClick={()=>{setTrackMenu(undefined);props.onArrangementTrackAction?.({type:'ungroup',groupId:group.id});}}>解组（保留轨道） <kbd>{groupingModifier}Shift+G</kbd></button>
        </div>;
      }
      const track=project.tracks.find(t=>t.id===trackMenu.id);if(!track||!menuDeleteCheck)return null;const children=audioTrackChildren(project.tracks, track.id),inspection=menuDeleteCheck,clips=project.audioClips?.filter(c=>c.trackId===track.id)??[];
      const scope = new Set(markedSet.has(track.id) ? selectedIds : [track.id]);
      const eligible = new Set([...scope].filter(id => {
        const t = selectableById.get(id);
        return t && t.kind !== 'audio' && !t.locked;
      }));
      const midiRegions = project.regions.filter(r => eligible.has(r.trackId));
      const selectMidi = (regions: Region[]) => {
        if (!regions.length || current.current.project !== trackMenu.owner) return;
        setTrackMenu(undefined);
        const primary = regions.find(r => r.id === props.selectedRegion) ?? regions.find(r => r.trackId === track.id) ?? regions[0];
        props.onRegionSelection?.(new Set(regions.map(r => r.id)), primary.id);
        scroll.current?.querySelector<HTMLElement>('.arrangement-content')?.focus({preventScroll:true});
        props.onGestureMessage?.('已选中 ' + regions.length + ' 个 MIDI 片段' + (scope.size > eligible.size ? '（已跳过锁定或音频轨）' : ''));
      };
      const cycle = props.cycleRange;
      const inside = cycle && midiRegions.filter(r => r.start >= cycle.start && r.start + r.length <= cycle.end);
      return <div ref={trackMenuElement} tabIndex={-1} className="audio-region-menu context-menu track-context-menu" data-glass-surface="menu" role="menu" aria-label={`轨道菜单 ${track.name}`} style={{ "--context-x": trackMenu.x + "px", "--context-y": trackMenu.y + "px" } as React.CSSProperties} onPointerDown={e=>e.stopPropagation()} onContextMenu={e=>e.preventDefault()} onKeyDown={e=>{e.stopPropagation();const buttons=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')],i=buttons.indexOf(document.activeElement as HTMLButtonElement);if(e.key==='Escape'){e.preventDefault();closeTrackMenu();}else if(e.key==='Tab')setTrackMenu(undefined);else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();buttons[(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();}}}>
      <strong title={track.name}>轨道：{track.name}</strong>
      {agentTargetItem({kind:'track',id:track.id,tick:trackMenu.tick})}
      {props.onRegionSelection && midiRegions.length > 0 && <>
        <button role="menuitem" onClick={() => selectMidi(midiRegions)} title="仅选择可见、未锁定的音符轨道">
          {scope.size > 1 ? '选中所选轨道的 MIDI 片段' : '选中本轨全部 MIDI 片段'} <kbd>{midiRegions.length}</kbd>
        </button>
        {inside && <button role="menuitem" disabled={!inside.length} onClick={() => selectMidi(inside)}
          title="限所选轨道，只选完全落在循环范围内的片段，不截断跨界片段">仅选中循环内完整片段 <kbd>{inside.length}</kbd></button>}
      </>}
      {props.onArrangementTrackAction && canGroupSelection && selectedIds.includes(track.id) && <button role="menuitem" onClick={() => {setTrackMenu(undefined); groupMarkedTracks();}}>将 {checkedTracks.length} 条轨道建组 <kbd>{groupingModifier}G</kbd></button>}

      {(() => { const group = arrangementGroupMembers(project).find(g => g.trackIds.includes(track.id)); return group && props.onArrangementTrackAction ? <>
        <label className="track-group-name-editor">分组名称 <input aria-label="分组名称" type="text" defaultValue={group.name} maxLength={100} onKeyDown={e => {
          if (e.key !== 'Enter') return;
          e.preventDefault(); const name = e.currentTarget.value;
          setTrackMenu(undefined); props.onArrangementTrackAction?.({ type: 'rename', groupId: group.id, name });
        }} /></label>
        <button role="menuitem" onClick={() => { setTrackMenu(undefined); props.onArrangementTrackAction?.({ type: 'ungroup', groupId: group.id }); }}>解组（保留轨道） <kbd>{groupingModifier}Shift+G</kbd></button>
      </> : null; })()}
      {track.drumPresetId&&<button role="menuitem" disabled={track.locked} onClick={()=>{setTrackMenu(undefined);props.onTrackOpen?.(track);}}>编辑鼓组预置…</button>}
      {track.kind === 'audio' && !track.audioGroup && props.onImportAudio && <button role="menuitem" disabled={track.locked}
        onClick={() => { setTrackMenu(undefined); props.onImportAudio?.(track.id); }}>导入音频文件…</button>}
      {clips.length===1&&<button role="menuitem" onClick={()=>{setTrackMenu(undefined);showAudioMenu(clips[0],trackMenu.x,trackMenu.y);}}>片段处理…</button>}
      <button role="menuitem" disabled={!inspection.ok||!props.onTrackDelete} title={inspection.ok?'可撤销，保留磁盘音频':inspection.reason} onClick={()=>{if(current.current.project!==trackMenu.owner)return;setTrackMenu(undefined);props.onTrackDelete?.(track.id);}}>{track.audioGroup?`删除分轨组及 ${children.length} 条子轨`:'删除轨道'}</button>
      <small>{track.audioGroup?'同时删除全部子轨及其片段。':'删除此轨道及其片段。'}磁盘资源保留，可撤销。{!inspection.ok&&inspection.reason}</small>
      </div>;})()}
    {chordMenu && (() => {
      const { target, trigger, x, y } = chordMenu;
      const close = (focusTarget = trigger) => {
        focusTarget.focus({ preventScroll: true });
        setChordMenu(undefined);
      };
      return <div ref={chordMenuElement} className="audio-region-menu context-menu" data-chord-menu data-glass-surface="menu" role="menu" aria-label="全局和弦菜单"
        style={{ "--context-x": x + "px", "--context-y": y + "px" } as React.CSSProperties} onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setChordMenu(undefined);
        }} onKeyDown={event => {
          if (isChordDeleteKey(event)) { event.preventDefault(); event.stopPropagation(); return; }
          if (event.key === 'Escape') close();
          else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
          } else return;
          event.preventDefault(); event.stopPropagation();
        }}>
        {'tick' in target ? <button type="button" role="menuitem" onClick={() => {
          close();
          props.onCreateGlobalChord?.(target.tick);
        }}>创建和弦</button> : <>
          <button type="button" role="menuitem" onClick={() => {
            close();
            props.onEditGlobalChord?.(target.groupStart, target.chordStart);
          }}>编辑和弦…</button>
          {props.onDeleteGlobalChord && <button type="button" role="menuitem" onClick={() => {
            close(chordLane.current ?? trigger);
            props.onDeleteGlobalChord?.(target.groupStart, target.chordStart);
          }}>删除和弦</button>}
        </>}
      </div>;
    })()}
    {audioMenu && (() => {
      const { clip, section } = audioMenu;
      const locked = project.tracks.find(track => track.id === clip.trackId)?.locked;
      const splitIds = props.selectedAudioClips?.has(clip.id) ? props.selectedAudioClips : new Set([clip.id]);
      const cut = planAudioSplit(project, splitIds, props.playhead, new Set(visibleTracks.map(track => track.id)));
      const multipleSources = splitIds.size > 1;
      const act = (action: Parameters<NonNullable<Props['onAudioAction']>>[1]) => {
        setAudioMenu(undefined);
        props.onAudioAction?.(clip, action);
      };
      return <div ref={clipMenuElement} tabIndex={-1} className="audio-region-menu context-menu" data-glass-surface="menu" role="menu" aria-label={`音频片段菜单 ${clip.name}`} style={{ "--context-x": audioMenu.x + "px", "--context-y": audioMenu.y + "px" } as React.CSSProperties} onKeyDown={event => navigateClipMenu(event, () => closeClipMenu(true))} onClick={event => event.stopPropagation()}>
        {agentTargetItem({kind:'audio',id:clip.id})}
        <div className="context-heading"><strong title={clip.name}>{clip.name}</strong>{clip.tempoAnalysis && <span>{clip.tempoAnalysis.stable === false ? '≈ ' : ''}{clip.tempoAnalysis.bpm} BPM</span>}</div>
        <div className="context-divider" role="separator" />
        {props.hasUsedStemSplitter && <button role="menuitem" aria-label="大分轨拆分器（快捷入口）" disabled={locked || multipleSources}
          title={multipleSources ? '请选择一个音频片段进行分轨。' : undefined} onClick={() => act('split')}>大分轨拆分器…</button>}
        <button role="menuitem" disabled={!cut.ok} title={cut.ok ? undefined : cut.reason} onClick={() => act('split-at-playhead')}>在播放头拆分片段</button>
        <button role="menuitem" aria-label="处理 ▸" aria-expanded={section === 'processing'} onClick={() => setAudioMenu({ ...audioMenu, section: section === 'processing' ? undefined : 'processing' })}>处理 {section === 'processing' ? <CaretDown size={12} /> : <CaretRight size={12} />}</button>
        {section === 'processing' && <button className="region-menu-child" role="menuitem" disabled={locked || multipleSources}
          title={multipleSources ? '请选择一个音频片段进行分轨。' : undefined} onClick={() => act('split')}>大分轨拆分器…</button>}
        <button role="menuitem" aria-label="和弦 ▸" aria-expanded={section === 'chords'} onClick={() => setAudioMenu({ ...audioMenu, section: section === 'chords' ? undefined : 'chords' })}>和弦 {section === 'chords' ? <CaretDown size={12} /> : <CaretRight size={12} />}</button>
        {section === 'chords' && <>
          <button className="region-menu-child" role="menuitem" disabled={locked} onClick={() => act('chords')}>分析和弦</button>
          {!!regionChords(clip)?.length && <button className="region-menu-child" role="menuitem" disabled={locked} onClick={() => act('edit-chords')}>编辑片段和弦…</button>}
          <button className="region-menu-child" role="menuitem" disabled={locked} onClick={() => act('apply-chords')}>将片段和弦应用到和弦轨</button>
          <button className="region-menu-child" role="menuitem" disabled={locked || !project.chordTrack?.length} onClick={() => act('read-chords')}>应用全局和弦轨的和弦</button>
        </>}
        <button role="menuitem" aria-expanded={section === 'tempo'} onClick={() => setAudioMenu({ ...audioMenu, section: section === 'tempo' ? undefined : 'tempo' })}>智能速度 {section === 'tempo' ? <CaretDown size={12} /> : <CaretRight size={12} />}</button>
        {section === 'tempo' && <>
          <button className="region-menu-child" role="menuitem" disabled={locked || multipleSources || !window.desktop?.startAudioAssist} onClick={() => act('detect-tempo')}>{clip.tempoAnalysis ? '重新检测曲速与首拍' : '检测曲速与首拍'}</button>
          <button className="region-menu-child" role="menuitem" disabled={locked || multipleSources || visibleFirstBeat(clip) === undefined} onClick={() => act('align-tempo')}>对齐首拍到小节</button>
          <button className="region-menu-child" role="menuitem" disabled={locked || multipleSources || visibleFirstBeat(clip) === undefined} onClick={() => act('apply-tempo')}>{clip.tempoAnalysis?.stable === false ? '应用估算曲速并对齐' : '应用曲速并对齐'}</button>
          {clip.tempoAnalysis && <div className="context-tempo-correction" role="group" aria-label="修正检测曲速">
            <span>拍速倍数</span>
            <button role="menuitem" aria-label="将检测曲速减半" disabled={locked || multipleSources || clip.tempoAnalysis.bpm < 90} onClick={() => act('halve-tempo')}>½</button>
            <button role="menuitem" aria-label="将检测曲速加倍" disabled={locked || multipleSources || clip.tempoAnalysis.bpm > 120} onClick={() => act('double-tempo')}>2×</button>
          </div>}
        </>}
        <div className="context-divider" role="separator" />
        <button role="menuitem" disabled={locked} onClick={() => act('mute')}>{clip.muted ? '取消片段静音' : '静音片段'}</button>
        <button role="menuitem" disabled={!window.desktop?.exportAudioRegions} onClick={() => act('export-wav')}>{multipleSources ? '导出所选音频片段为 WAV…' : '导出音频片段为 WAV…'}</button>
        <button role="menuitem" onClick={() => act('relink')}>重新定位音频素材…</button>
        <button className="context-danger" role="menuitem" disabled={locked} onClick={() => act('delete')}>删除片段</button>
        <small>位置 {meter.format(clip.start)} · {clip.durationSeconds.toFixed(2)} 秒</small>
      </div>;
    })()}
    {regionMenu && (() => {
      const { region, chords } = regionMenu;
      const locked = !!project.tracks.find(track => track.id === region.trackId)?.locked;
      const act = (action: RegionChordAction) => { setRegionMenu(undefined); props.onMidiChordAction?.(region, action); };
      return <div ref={clipMenuElement} tabIndex={-1} className="audio-region-menu context-menu" data-glass-surface="menu" role="menu" aria-label={`片段菜单 ${patternsById.get(region.patternId)?.name ?? ''}`} style={{ "--context-x": regionMenu.x + "px", "--context-y": regionMenu.y + "px" } as React.CSSProperties} onKeyDown={event => navigateClipMenu(event, () => closeClipMenu(true))} onClick={event=>event.stopPropagation()}>
        <strong>{region.name ?? patternsById.get(region.patternId)?.name}</strong>
        {agentTargetItem({kind:'region',id:region.id})}
        {props.onMidiChordAction && <>
          <button role="menuitem" aria-label="和弦 ▸" aria-expanded={!!chords} onClick={() => setRegionMenu({ ...regionMenu, chords: !chords })}>和弦 {chords ? <CaretDown size={12} /> : <CaretRight size={12} />}</button>
          {chords && <>
            <button className="region-menu-child" role="menuitem" disabled={locked} onClick={() => act('chords')}>分析和弦</button>
            {!!region.chords?.length && <button className="region-menu-child" role="menuitem" disabled={locked} onClick={() => act('edit-chords')}>编辑片段和弦…</button>}
            <button className="region-menu-child" role="menuitem" disabled={locked} onClick={() => act('apply-chords')}>将片段和弦应用到和弦轨</button>
            <button className="region-menu-child" role="menuitem" disabled={locked || !project.chordTrack?.length} onClick={() => act('read-chords')}>应用全局和弦轨的和弦</button>
          </>}
        </>}
        {props.onMuteRegions && <button role="menuitem" disabled={locked || !selectedRegionIds.has(region.id) || !!props.selectedAudioClips?.size}
          onClick={()=>{props.onMuteRegions?.(region);closeClipMenu(true);}}>
          {project.regions.some(r=>selectedRegionIds.has(r.id) && !r.muted) ? '静音所选片段' : '取消所选片段静音'}
        </button>}
        {props.onRegionAction && ([['copy','复制片段'],['cut','剪切片段'],['paste','在播放头粘贴'],['duplicate','独立复制'],['delete','删除所选片段']] as const)
          .map(([action,label]) => <button key={action} role="menuitem" disabled={action!=='copy' && locked} onClick={()=>{props.onRegionAction?.(region,action);setRegionMenu(undefined);}}>{label}</button>)}
      </div>;
    })()}
  </div>;
}
