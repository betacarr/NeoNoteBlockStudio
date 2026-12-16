import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Check, Copy, FileAudio, FilePlus, FolderOpen, GithubLogo, Megaphone, QrCode, Users, X } from '@phosphor-icons/react';
import { APP_NAME, APP_VERSION } from '../core/app-identity';
import { COMMUNITY_LINKS, QQ_GROUP } from '../core/community';
import type { RecentProject } from '../core/types';
import { Modal } from './Modal';

type Props = {
  current?: string;
  error: string;
  onResume(): void;
  onNew(): Promise<void>;
  onCommunity(): void;
  onBrowse(): Promise<void>;
  onOpen(path: string): Promise<void>;
};

const dayFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
const clockFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
// The publication index excludes images. Source builds still have the group number and join link.
const groupCard = import.meta.glob<string>('./assets/qq-group.jpg', { eager: true, import: 'default', query: '?url' })['./assets/qq-group.jpg'];

function recentTime(date: Date, today: Date) {
  if (date.toDateString() === today.toDateString()) return clockFormat.format(date);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? '昨天' : dayFormat.format(date);
}

export function CommunityDialog({ onClose }: { onClose(): void }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copyNumber() {
    try {
      if (window.desktop?.copyCommunityNumber) await window.desktop.copyCommunityNumber();
      else await navigator.clipboard.writeText(QQ_GROUP);
      setCopy('copied');
    }
    catch { setCopy('failed'); }
  }
  return <Modal title="QQ 交流群" onClose={onClose}><div className="hub-qq-dialog">
    <h3>百鸽园-红石音乐幼儿园</h3>
    {groupCard && <div className="hub-qq-code"><img src={groupCard} alt="使用 QQ 扫码加入群聊" /></div>}
    <div className="hub-qq-details"><span>群号 <strong>{QQ_GROUP}</strong></span>
      <button type="button" aria-label="复制群号" title="复制群号" onClick={() => void copyNumber()}>{copy === 'copied' ? <Check /> : <Copy />}</button>
    </div>
    <a className="hub-join" href={COMMUNITY_LINKS.qq} target="_blank" rel="noreferrer">打开加群链接 <ArrowUpRight /></a>
    <span role="status">{copy === 'copied' ? '群号已复制' : copy === 'failed' ? '请选中群号复制' : ''}</span>
  </div></Modal>;
}

export function ProjectHub({ current, error, onResume, onNew, onBrowse, onOpen, onCommunity }: Props) {
  const [items, setItems] = useState<RecentProject[]>([]);
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState('');
  const pending = useRef(false), recents = window.desktop?.recentProjects;
  const today = new Date();
  useEffect(() => {
    let active = true;
    void recents?.list().then(list => { if (active) setItems(list); }).catch(() => { if (active) setIssue('读取最近工程失败。'); });
    return () => { active = false; };
  }, [recents]);
  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setIssue('');
    try { await action(); }
    catch (cause) { setIssue(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(cause)); }
    finally { pending.current = false; setBusy(false); }
  }
  return <main className="project-hub" aria-label="工程管理">
    <aside className="hub-sidebar" aria-label="NeoNBS 社区">
      <div className="hub-identity"><strong>{APP_NAME}</strong><span>{APP_VERSION}</span></div>
      <div className="hub-community">
        <a href={COMMUNITY_LINKS.repository} target="_blank" rel="noreferrer"><GithubLogo /><span>GitHub 仓库</span><ArrowUpRight /></a>
        <button type="button" onClick={onCommunity} aria-haspopup="dialog"><Users /><span>QQ 交流群</span><QrCode /></button>
        <section className="hub-notice" aria-label="公告"><h2><Megaphone />公告</h2><p>规划共创招募 <small>待公布</small></p></section>
      </div>
    </aside>
    <section className="hub-projects" aria-labelledby="hub-title">
      <header className="hub-heading"><h1 id="hub-title">工程</h1>
        {current && <button className="hub-resume" type="button" onClick={onResume} disabled={busy}><ArrowLeft />返回编辑 · {current}</button>}
      </header>
      <div className="hub-actions">
        <button type="button" className="hub-primary" disabled={busy} onClick={() => void run(onNew)}><FilePlus />新建工程</button>
        <button type="button" disabled={busy} onClick={() => void run(onBrowse)}><FolderOpen />打开工程…</button>
      </div>
      <h2 id="recent-heading">最近工程</h2>
      <div className="hub-list" aria-labelledby="recent-heading">{items.length ? <ul>{items.map(item => {
        const index = Math.max(item.path.lastIndexOf('/'), item.path.lastIndexOf('\\'));
        const name = item.path.slice(index + 1), folder = item.path.slice(0, index + 1);
        const opened = new Date(item.openedAt);
        return <li key={item.path}><button className="hub-file" type="button" disabled={busy} title={item.path} onClick={() => void run(() => onOpen(item.path))}>
          <FileAudio size={20} /><span><strong>{name}</strong><small>{folder}</small></span>
          <time dateTime={opened.toISOString()} title={opened.toLocaleString('zh-CN')}>{recentTime(opened, today)}</time>
        </button><button type="button" className="hub-remove" aria-label={'从最近工程移除 ' + name} title="从最近工程移除" disabled={busy} onClick={() => void run(async () => { if (recents) setItems(await recents.forget(item.path)); })}><X /></button></li>;
      })}</ul> : <p className="hub-empty">暂无最近工程</p>}</div>
      {(issue || error) && <p role="alert" className="hub-error">{issue || error}</p>}
    </section>
  </main>;
}
