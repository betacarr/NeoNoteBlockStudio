import { useLayoutEffect, useRef, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import type { Instrument, InstrumentId } from '../core/types';
import { InstrumentBlock } from './InstrumentBlock';

export interface InstrumentSource {
  instruments: readonly Instrument[];
  loaded: (id: InstrumentId) => boolean;
}

export function InstrumentLibrary({ instruments, loaded, value, onPick, revealCurrent = false }: InstrumentSource & {
  value?: InstrumentId;
  onPick: (id: InstrumentId) => void;
  revealCurrent?: boolean;
}) {
  const [search, setSearch] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const query = search.trim().toLowerCase();
  const matches = instruments.filter(i => `${i.name} ${i.englishName}`.toLowerCase().includes(query));
  useLayoutEffect(() => {
    const container = list.current!;
    container.scrollTop = 0;
    if (revealCurrent && !query) container.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }, [query, revealCurrent]);
  return <>
    <label className="search"><MagnifyingGlass size={13} />
      <input aria-label="搜索音色" placeholder="搜索音色…" value={search} onChange={e => setSearch(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); if (matches.length) onPick(matches[0].id); }
          if (e.key === 'ArrowDown') { e.preventDefault(); list.current?.querySelector('button')?.focus(); }
        }} />
    </label>
    <div className="instrument-list" ref={list} onKeyDown={event => {
      if (!(event.target instanceof HTMLButtonElement) || !['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? event.target.nextElementSibling : event.target.previousElementSibling;
      if (next instanceof HTMLButtonElement) next.focus();
    }}>
      {matches.map(ins => {
        const ready = loaded(ins.id);
        return <button type="button" key={ins.id} className={`instrument-item ${value === ins.id ? 'selected' : ''}`}
          aria-pressed={value === ins.id} onClick={() => onPick(ins.id)}>
          <span className="instrument-glyph" style={{color:ins.color}}><InstrumentBlock instrumentId={ins.id} size={28}/></span>
          <span><strong>{ins.name}</strong><small>{ins.englishName}</small></span>
          <i className={`sample-dot ${ready ? 'loaded' : ''}`} title={ready ? '采样已加载' : '未加载采样'}/>
        </button>;
      })}
      {!matches.length && <p className="field-hint">没有匹配的音色</p>}
    </div>
  </>;
}
