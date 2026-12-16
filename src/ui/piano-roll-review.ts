import { canvasTokens } from './canvas-tokens';
import { flattenNotes } from '../core/project';
import { createMeterMap } from '../core/meter';
import { noteName } from '../core/instruments';
import type { Project } from '../core/types';
export async function pianoRollImage(project: Project, trackId: string, start: number, end: number) {
  const colors = canvasTokens();
  const width = 1200,
    height = 400,
    left = 64,
    top = 32,
    bottom = 16;
  const canvas = new OffscreenCanvas(width, height),
    ctx = canvas.getContext('2d')!;
  const track = project.tracks.find((t) => t.id === trackId)!;
  const notes = flattenNotes({ ...project, regions: project.regions.filter((r) => r.trackId === trackId) }, true).filter(
    (n) => n.absoluteTick < end && n.absoluteTick + Math.max(1, n.duration) > start,
  );
  const low = notes.reduce((n, v) => Math.min(n, v.midi), notes[0]?.midi ?? 60) - 1,
    high = notes.reduce((n, v) => Math.max(n, v.midi), notes[0]?.midi ?? 72) + 1;
  const row = (height - top - bottom) / (high - low + 1),
    scale = (width - left) / (end - start);
  const x = (t: number) => left + (t - start) * scale,
    y = (m: number) => top + (high - m) * row;
  ctx.fillStyle = colors['bg-canvas'];
  ctx.fillRect(0, 0, width, height);
  ctx.font = '13px sans-serif';
  ctx.fillStyle = colors['fg-primary'];
  ctx.fillText(track.name, 8, 18, 250);
  for (let m = low; m <= high; m++) {
    if ([1, 3, 6, 8, 10].includes((m + 12) % 12)) {
      ctx.fillStyle = colors['bg-well'];
      ctx.fillRect(left, y(m), width - left, row);
    }
    if (m % 12 === 0 || high - low < 16) {
      ctx.fillStyle = colors['fg-secondary'];
      ctx.fillText(noteName(m), 8, y(m) + Math.min(14, row));
    }
  }
  const meter = createMeterMap(project);
  for (const mark of meter.grid(start, end, scale)) {
    ctx.fillStyle = mark.kind === 'bar' ? colors['border-strong'] : colors['border-subtle'];
    ctx.fillRect(x(mark.tick), top, 1, height - top - bottom);
    if (mark.kind === 'bar') {
      ctx.fillStyle = colors['fg-secondary'];
      ctx.fillText(String(mark.bar), x(mark.tick) + 3, top - 3);
    }
  }
  ctx.fillStyle = track.color;
  for (const n of notes) {
    ctx.globalAlpha = 0.35 + 0.65 * n.velocity;
    const a = Math.max(start, n.absoluteTick),
      b = Math.min(end, n.absoluteTick + Math.max(1, n.duration));
    ctx.fillRect(x(a), y(n.midi) + 1, Math.max(2, (b - a) * scale - 1), Math.max(1, row - 2));
  }
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
}
