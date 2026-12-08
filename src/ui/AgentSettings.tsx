import { useEffect, useState, useSyncExternalStore } from 'react';
import { agentGuide } from '../agent/guide';
import type { AgentDesktop, AgentState, BankInfo } from '../agent/protocol';
import type { BackendId, Project, Track } from '../core/types';
import type { AudioEngine } from '../audio/engine';
import type { ActivitySettings } from '../agent/activity-types';
import type { AgentActivityStore } from './use-agent-activity';
export function AgentSettings({
  activityStore,
  api,
  state,
  update,
  project,
  savedProject,
  track,
  engine,
  execute,
  message,
}: {
  activityStore: AgentActivityStore;
  api: AgentDesktop;
  state: AgentState;
  update: (p: Promise<AgentState>) => void;
  project: Project;
  savedProject: boolean;
  track?: Track;
  engine: AudioEngine;
  execute: (cmd: string, args: unknown) => void;
  message: (s: string) => void;
}) {
  const activity = useSyncExternalStore(activityStore.subscribe, activityStore.getSettings);
  const onActivitySettings = activityStore.setSettings;
  const [banks, setBanks] = useState<BankInfo[]>([]),
    [working, setWorking] = useState(false),
    [error, setError] = useState('');
  const [presets, setPresets] = useState<{ name: string; bank: number; program: number }[]>([]);
  const bankId = track?.monitor?.soundfontId ?? banks[0]?.id;
  useEffect(() => {
    let live = true;
    void api
      .banks()
      .then((b) => {
        if (live) setBanks(b);
      })
      .catch((e) => setError(String(e)));
    return () => {
      live = false;
    };
  }, [api]);
  useEffect(() => {
    let live = true;
    setPresets([]);
    if (bankId)
      void engine.soundfont
        .presets(bankId)
        .then((p) => {
          if (live) setPresets(p);
        })
        .catch((e) => {
          if (live) setError(String(e));
        });
    return () => {
      live = false;
    };
  }, [engine, bankId]);
  async function add(source: 'file' | 'system' | 'default') {
    setWorking(true);
    setError('');
    try {
      const b = await api.addBank(source);
      if (b) {
        setBanks(await api.banks());
        message('已登记音色库 ' + b.name);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  }
  const monitor = (patch: Partial<NonNullable<Track['monitor']>>) =>
    track && execute('track.setMonitor', { trackId: track.id, ...track.monitor, backend: 'soundfont', ...patch });
  return (
    <div className="agent-settings">
      <fieldset>
        <legend>当前工程 · Agent</legend>
        <label>
          <input type="checkbox" checked={state.enabled} onChange={(e) => update(api.enable(e.target.checked))} /> 允许 Agent 控制
        </label>
        <small>{savedProject ? '仅在本机记住此工程的选择。' : '保存为 NBSX 后，本机会记住此工程的选择。'}</small>
        <details className="agent-guide">
          <summary>Agent 操作说明</summary>
          <p>{agentGuide}</p>
          <button type="button" onClick={() => void navigator.clipboard.writeText(agentGuide)
            .then(() => message('已复制 Agent 操作说明')).catch(error => setError(String(error)))}>复制操作说明</button>
        </details>
        <label>
          审阅时长上限{' '}
          <select value={state.renderSeconds} onChange={(e) => update(api.setRenderLimit(+e.target.value))}>
            {[15, 30, 60, 120, 300].map((v) => (
              <option key={v} value={v}>
                {v} 秒
              </option>
            ))}
          </select>
        </label>
        <div>
          <button onClick={() => update(api.chooseOutput())}>选择输出目录…</button>{' '}
          {state.outputDirectory ?? '工程同级的 .agent-out 目录'}
        </div>
      </fieldset>
      <fieldset>
        <legend>操作记录与动效</legend>
        <label>工作区反馈
          <select value={activity.mode} onChange={e => onActivitySettings({...activity, mode: e.target.value as ActivitySettings['mode']})}>
            <option value="silent">静默 · 仅记录</option><option value="standard">标准 · 保持视图</option>
            <option value="follow">跟随 · 定位操作目标</option>
          </select>
        </label>
        <label>动效强度
          <select value={activity.motion} onChange={e => onActivitySettings({...activity, motion: e.target.value as ActivitySettings['motion']})}>
            <option value="full">完整</option><option value="subtle">轻柔</option><option value="off">关闭</option>
          </select>
        </label>
        <label>本次运行保留
          <select value={activity.historyLimit} onChange={e => onActivitySettings({...activity, historyLimit: Number(e.target.value)})}>
            {[100,500,1000].map(n => <option key={n} value={n}>最近 {n} 条</option>)}
          </select>
        </label>
      </fieldset>
      <fieldset>
        <legend>监听音源</legend>
        <label>
          工程默认{' '}
          <select
            value={project.audio.previewBackend ?? 'minecraft'}
            onChange={(e) => execute('project.setPreviewBackend', { backend: e.target.value as BackendId })}
          >
            <option value="minecraft">Minecraft</option>
            <option value="soundfont">SoundFont / DLS</option>
          </select>
        </label>
        <div>
          <button disabled={working} onClick={() => void add('file')}>
            添加 SF2 / SF3 / DLS…
          </button>{' '}
          {window.desktop?.platform === 'win32' && (
            <button disabled={working} onClick={() => void add('system')}>
              使用系统 GM
            </button>
          )}{' '}
          <button disabled={working} onClick={() => void add('default')}>
            下载 GeneralUser GS（32 MB）
          </button>
        </div>
        <p>{working ? '正在加载音色库…' : banks.map((b) => b.name).join(' · ') || '尚未登记 GM 音色库'}</p>
        {track && track.kind !== 'audio' && (
          <>
            <label>
              {track.name}{' '}
              <select
                disabled={track.locked}
                value={track.monitor?.backend ?? 'inherit'}
                onChange={(e) =>
                  execute(
                    'track.setMonitor',
                    e.target.value === 'inherit'
                      ? { trackId: track.id, backend: 'inherit' }
                      : { trackId: track.id, backend: e.target.value },
                  )
                }
              >
                <option value="inherit">跟随工程</option>
                <option value="minecraft">Minecraft</option>
                <option value="soundfont">SoundFont / DLS</option>
              </select>
            </label>
            {!!banks.length && (
              <label>
                音色库{' '}
                <select disabled={track.locked} value={bankId} onChange={(e) => monitor({ soundfontId: e.target.value })}>
                  {banks.map((b) => (
                    <option value={b.id} key={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!!presets.length && (
              <label>
                GM 音色{' '}
                <select
                  disabled={track.locked}
                  value={
                    track.monitor?.program === undefined
                      ? ''
                      : (track.monitor?.bank ?? (track.midiChannel === 9 ? 128 : 0)) + '/' + track.monitor.program
                  }
                  onChange={(e) => {
                    const [bank, program] = e.target.value.split('/').map(Number);
                    if (!e.target.value)
                      execute('track.setMonitor', { trackId: track.id, backend: 'soundfont', soundfontId: bankId });
                    else monitor({ backend: 'soundfont', soundfontId: bankId, bank, program });
                  }}
                >
                  <option value="">跟随 MIDI</option>
                  {presets.map((p) => (
                    <option key={p.bank + '/' + p.program} value={p.bank + '/' + p.program}>
                      {p.bank}/{p.program} · {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </div>
  );
}
