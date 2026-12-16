/** Resolve the CSS palette once, never inside the note or waveform loops. */
const names = ['bg-canvas','bg-well','accent','accent-fg','accent-soft','accent-border','border-subtle','border-strong',
  'glass-control','glass-active','fg-primary','fg-secondary','fg-muted','focus-ring','state-danger','state-warning','radius-note'] as const;
type Palette = Record<typeof names[number], string>;
let palette: Palette | undefined;
let appearance: string | undefined;
if (typeof window !== 'undefined') {
  for (const query of ['(forced-colors: active)','(prefers-reduced-transparency: reduce)'])
    window.matchMedia?.(query)?.addEventListener?.('change', () => { palette = undefined; });
}
export function canvasTokens(): Palette {
  const root = typeof document === 'undefined' ? undefined : document.documentElement;
  const nextAppearance = root?.dataset.appearance;
  if (!palette || appearance !== nextAppearance) {
    appearance = nextAppearance;
    const styles = root && typeof getComputedStyle === 'function' ? getComputedStyle(root) : undefined;
    palette = Object.fromEntries(names.map(k=>[k,styles?.getPropertyValue('--'+k).trim() || (k === 'radius-note' ? '2px' : 'CanvasText')])) as Palette;
  }
  return palette;
}
