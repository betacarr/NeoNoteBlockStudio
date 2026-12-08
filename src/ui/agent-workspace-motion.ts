import type { ActivityVisual } from '../agent/activity-types';
import type { Project } from '../core/types';
import './agent-workspace-motion.css';

interface Box { rect: DOMRect; value?: string }
type Geometry = Map<string, Box>;
const workspaceTargetLimit = 512;

function targets(root: HTMLElement, project: Project) {
  // Per track the workspace can show a header, strip and two parameter inputs.
  if (project.tracks.length * 4 + project.regions.length + (project.audioClips?.length ?? 0) > workspaceTargetLimit) return;
  const items = new Map<string, HTMLElement>();
  root.querySelectorAll<HTMLElement>('.track-header[data-track-id],.mixer-strip[data-track-id],[data-region-id],.lcd input[aria-label*="BPM"],.mixer-parameter input[type=range]').forEach(node => {
    const strip = node.closest<HTMLElement>('.mixer-strip');
    const track = strip?.dataset.trackId ?? 'master';
    const key = node.dataset.regionId ? 'clip/' + node.dataset.regionId
      : node.matches('.track-header') ? 'track/' + node.dataset.trackId
      : node.matches('.mixer-strip') ? 'strip/' + track
      : node.matches('[type=range]') ? (node.closest('.vertical') ? 'volume/' : 'pan/') + track : 'tempo';
    items.set(key, node);
  });
  return items;
}

export function captureWorkspace(root: HTMLElement, project: Project): Geometry | undefined {
  const nodes = targets(root, project);
  if (!nodes) return;
  const boxes: Geometry = new Map();
  for (const [key, node] of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width && rect.bottom >= 0 && rect.top <= innerHeight && rect.left <= innerWidth && rect.right >= 0)
      boxes.set(key, {rect, value: node instanceof HTMLInputElement ? node.value : undefined});
  }
  return boxes;
}

// Effects are disposable and never change the controls' values or hit targets.
export function animateWorkspace(root: HTMLElement, project: Project, zoom: number,
  {entry, motion}: ActivityVisual, before?: Geometry) {
  if (motion === 'off' || !root.animate) return;
  const full = motion === 'full';
  const scan = entry.category === 'query';
  const color = scan ? 'var(--fg-secondary)' : 'var(--accent)';
  const animations: Animation[] = [];
  const layers: HTMLElement[] = [];
  const play = (node: HTMLElement, frames: Keyframe[], duration = 780) => {
    animations.push(node.animate(frames, {duration: full ? duration : 420, easing: 'cubic-bezier(.22,.68,.3,1)'}));
  };
  function overlay(rect: DOMRect, kind: string, clip?: Element | null) {
    const el = document.createElement('span');
    el.className = 'agent-workspace-fx ' + kind;
    el.setAttribute('aria-hidden','true');
    const view = clip?.getBoundingClientRect();
    const left = Math.max(rect.left, view?.left ?? 0), right = Math.min(rect.right, view?.right ?? innerWidth);
    const top = Math.max(rect.top, view?.top ?? 0), bottom = Math.min(rect.bottom, view?.bottom ?? innerHeight);
    if (right <= left || bottom <= top) return;
    Object.assign(el.style, {left:left+'px', top:top+'px', width:(right-left)+'px', height:(bottom-top)+'px'});
    root.append(el);
    layers.push(el);
    return el;
  }
  const viewport = root.querySelector('.arrangement-scroll');
  const cleanup = () => {
    animations.forEach(a => a.cancel());
    layers.forEach(el => el.remove());
    root.removeEventListener('scroll',cleanup,true);
    window.removeEventListener('resize',cleanup);
  };
  root.addEventListener('scroll',cleanup,true);
  window.addEventListener('resize',cleanup);
  if (entry.status === 'preview') {
    if (viewport) {
      const scale = zoom / project.ppq;
      for (const change of entry.regions?.slice(0,32) ?? []) {
        const region = change.after ?? change.before;
        if (!region) continue;
        const row = root.querySelector('.arrangement-lane[data-track-id="' + CSS.escape(region.trackId) + '"]');
        if (!row) continue;
        const rect = row.getBoundingClientRect();
        const ghost = overlay(new DOMRect(rect.left + region.start*scale,rect.top+4,region.length*scale,rect.height-8),'preview',viewport);
        if (ghost) ghost.textContent = change.after ? '预演' : '预演删除';
      }
    }
    return cleanup;
  }
  const nodes = targets(root, project);
  if (!nodes && !(scan && viewport && entry.range)) return cleanup;
  const affected = new Set(entry.regions?.flatMap(r => r.after ? [r.after.id] : []));
  if (entry.regionId) affected.add(entry.regionId);
  if (entry.patternId) for (const r of project.regions) if (r.patternId === entry.patternId) affected.add(r.id);
  if (scan && viewport && entry.range) {
    const bounds = viewport.getBoundingClientRect();
    const region = project.regions.find(r => affected.has(r.id));
    const offset = entry.command === 'query.pattern' && region ? region.start - region.offset : 0;
    const scale = zoom / project.ppq;
    const lane = entry.trackId && root.querySelector('.arrangement-lane[data-track-id="' + CSS.escape(entry.trackId) + '"]');
    const row = lane ? lane.getBoundingClientRect() : bounds;
    const band = overlay(new DOMRect(bounds.left + (entry.range.start + offset) * scale - viewport.scrollLeft,
      row.top, Math.max(3, (entry.range.end - entry.range.start)*scale), row.height), 'scan', viewport);
    if (band) {
      play(band, [{opacity:0},{opacity:1,offset:.18},{opacity:0}], 850);
      if (full) play(band, [{backgroundPosition:'100% 0'},{backgroundPosition:'0% 0'}], 800);
    }
  }
  for (const [key, node] of nodes ?? []) {
    if (animations.length > 90) break;
    const old = before?.get(key);
    const isClip = key.startsWith('clip/');
    const isRow = key.startsWith('track/');
    const parameter = node instanceof HTMLInputElement && old?.value !== undefined && old.value !== node.value;
    const created = !scan && before && !old && isRow;
    const moved = !scan && old && isRow && Math.abs(node.getBoundingClientRect().top - old.rect.top) > 1;
    if (!parameter && !created && !moved && !(isClip && affected.has(node.dataset.regionId!))
      && !(entry.trackId && node.dataset.trackId === entry.trackId)) continue;
    const rect = node.getBoundingClientRect();
    if (!rect.width || rect.left > innerWidth || rect.bottom < 0 || rect.top > innerHeight || rect.right < 0) continue;
    const edge = 'inset 0 0 0 1.5px ' + color;
    play(node, [{boxShadow:edge, filter:'brightness('+(full ? 1.28 : 1.1)+')'}, {boxShadow:edge,offset:.34}, {boxShadow:'inset 0 0 0 1px transparent', filter:'brightness(1)'}]);
    if (!full || scan) continue;
    if (created) play(node,[{translate:'-10px 0',opacity:.45},{translate:'0 0',opacity:1}],320);
    if (old && (isClip || isRow)) {
      const dx = old.rect.left - rect.left, dy = old.rect.top - rect.top;
      if (dx || dy || old.rect.width !== rect.width) play(node, [
        {translate:dx+'px '+dy+'px',scale:old.rect.width/rect.width+' 1',transformOrigin:'left center'},
        {translate:'0 0',scale:'1 1',transformOrigin:'left center'}], 360);
    } else if (isClip && entry.regions?.some(r => !r.before && r.after?.id === node.dataset.regionId)) {
      play(node,[{scale:'.1 1',transformOrigin:'left center'},{scale:'1 1',transformOrigin:'left center'}],350);
    }
    if (parameter && old) {
      if (key === 'tempo') {
        const badge = overlay(new DOMRect(rect.left - 16, rect.bottom + 3, 132, 23), 'delta');
        if (badge) {
          badge.textContent = old.value + ' → ' + node.value + ' BPM';
          play(badge,[{opacity:0,translate:'0 -4px'},{opacity:1,translate:'0 0',offset:.16},{opacity:1,offset:.74},{opacity:0}],1100);
        }
      } else {
        const vertical = key.startsWith('volume/');
        const fraction = (v: string) => (+v - +node.min) / (+node.max - +node.min);
        const position = (v: string) => vertical ? '0 '+ (1-fraction(v))*rect.height+'px' : fraction(v)*rect.width+'px 0';
        const dot = overlay(new DOMRect(rect.left + (vertical ? rect.width/2 : 0)-4,rect.top + (vertical ? 0 : rect.height/2)-4,8,8),'knob');
        if (dot) play(dot,[{translate:position(old.value!),opacity:1},{translate:position(node.value),opacity:1,offset:.6},{translate:position(node.value),opacity:0}],560);
      }
    }
  }
  if (!scan && before && nodes) {
    const header = root.querySelector('.track-headers');
    for (const [key, old] of before) {
      if (layers.length >= 32) break;
      if (nodes.has(key) || !(key.startsWith('clip/') || key.startsWith('track/'))) continue;
      const ghost = overlay(old.rect, 'removed', key.startsWith('clip/') ? viewport : header);
      if (ghost) play(ghost, [{opacity:.9},{opacity:0,scale:full ? '.92 .8' : '1'}],520);
    }
  }
  return cleanup;
}
