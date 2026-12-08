import type { Preferences } from '../core/types';
interface Props { appearance: Preferences['appearance']; quality?: 'auto' | 'solid'; onQualityChange: (quality: 'auto' | 'solid') => void; onChange: (appearance: Preferences['appearance']) => void; }
export function LiquidGlassAppearance({ appearance, quality = 'auto', onQualityChange, onChange }: Props) {
  const enabled = appearance === 'liquid-glass';
  return <section className="appearance-settings" aria-label="外观偏好">
    <label className="appearance-choice"><span><strong>Liquid Glass · 实验</strong></span>
      <input type="checkbox" role="switch" aria-label="启用 Liquid Glass" checked={enabled} onChange={event => onChange(event.target.checked ? 'liquid-glass' : 'classic')} /></label>
    <label className="field"><span>玻璃渲染</span><select aria-label="玻璃渲染" disabled={!enabled} value={quality === 'solid' ? 'solid' : 'auto'} onChange={event => onQualityChange(event.target.value as 'auto' | 'solid')}><option value="auto">自动 · 支持时启用折射</option><option value="solid">纯色 · 低性能设备</option></select></label>
  </section>;
}
