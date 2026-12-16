import { afterEach, expect, it, vi } from 'vitest';
import { canvasTokens } from '../src/ui/canvas-tokens';

afterEach(() => vi.unstubAllGlobals());

it('refreshes the cached canvas palette on each appearance switch', () => {
  const root = { dataset: { appearance: 'classic' } };
  const styles = vi.fn(() => ({
    getPropertyValue: (name: string) => name === '--accent' ? root.dataset.appearance : '',
  }));
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('getComputedStyle', styles);
  const classic = canvasTokens();
  expect(classic.accent).toBe('classic');
  expect(canvasTokens()).toBe(classic);
  expect(styles).toHaveBeenCalledOnce();

  root.dataset.appearance = 'liquid-glass';
  const glass = canvasTokens();
  expect(glass.accent).toBe('liquid-glass');
  expect(canvasTokens()).toBe(glass);
  root.dataset.appearance = 'classic';
  expect(canvasTokens().accent).toBe('classic');
  expect(styles).toHaveBeenCalledTimes(3);
});
