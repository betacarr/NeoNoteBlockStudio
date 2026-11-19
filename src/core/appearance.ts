import type { Preferences } from './types';

// Optional floating-surface effect; the editor still starts in classic mode.
export const LIQUID_GLASS_AVAILABLE = true;
// Retained for the archived full-chrome optical fixture; it is not the public feature.
export const INTERNAL_LIQUID_GLASS = false;

export function availableAppearance(value: unknown, enabled: boolean = LIQUID_GLASS_AVAILABLE): Preferences['appearance'] {
  return enabled && value === 'liquid-glass' ? 'liquid-glass' : 'classic';
}
