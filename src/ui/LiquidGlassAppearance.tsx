import type { Preferences } from '../core/types';
interface Props { appearance: Preferences['appearance']; quality?: 'auto' | 'solid'; onQualityChange: (quality: 'auto' | 'solid') => void; onChange: (appearance: Preferences['appearance']) => void; }
export function LiquidGlassAppearance({ appearance, quality = 'auto', onQualityChange, onChange }: Props) {
  const enabled = appearance === 'liquid-glass';
  return <section className="appearance-settings" aria-label="外观偏好">
    <h3>界面外观</h3><p className="modal-intro">选择这台设备上的界面风格，即时生效。</p>
    <label className="appearance-choice"><span><strong>Liquid Glass · 实验</strong><small>在菜单、提示和状态消息中显示背景折射与边缘高光。</small></span>
      <input type="checkbox" role="switch" aria-label="启用 Liquid Glass" checked={enabled} onChange={event => onChange(event.target.checked ? 'liquid-glass' : 'classic')} /></label>
    <p className="appearance-state" role="status">{enabled ? '已启用 Liquid Glass' : '当前使用经典界面'}</p>
    <label className="field"><span>玻璃渲染</span><select aria-label="玻璃渲染" disabled={!enabled} value={quality === 'solid' ? 'solid' : 'auto'} onChange={event => onQualityChange(event.target.value as 'auto' | 'solid')}><option value="auto">自动 · 支持时启用折射</option><option value="solid">纯色 · 低性能设备</option></select></label>
    <p className="field-hint">减少动态、减少透明度、高对比度或能力不足时自动使用纯色。外观仅保存在本机；时间轴、音符与波形保持清晰。</p>
  </section>;
}
