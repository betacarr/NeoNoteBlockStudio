import { useMemo, useState } from 'react';
import { planPhraseAudition } from '../audio/phrase-audition';
import type { ShapePlan } from '../core/note-shape';
import { usePhrasePlayback, type PhraseOutput } from './usePhrasePlayback';

interface Props { plan:ShapePlan;visible:ReadonlySet<string>;output:PhraseOutput }

export function VelocityCompare({plan,visible,output}:Props) {
  const [side,setSide]=useState<'A'|'B'>('A');
  const identity=useMemo(()=>({plan,visible,native:output.native}),[plan,visible,output.native]);
  const {stage,error,listen,stop}=usePhrasePlayback(output,identity);
  const busy=stage==='loading' || stage==='playing';
  const s=plan.source;
  function audition(next:'A'|'B') {
    if (plan.command.kind==='trim') return;
    setSide(next);
    // Build on demand, never in a slider/drag update or a render.
    void listen(()=>planPhraseAudition({project:s.project,visible,
      selection:{kind:'notes',primaryId:s.primary.id,ids:s.ids,roll:s.roll}},
      false,output.native,next==='B'?plan.changes:undefined));
  }
  return <div className="shape-compare">
    <div className="shape-compare-controls" aria-label="力度对比试听" role="group">
      <button type="button" aria-pressed={busy && side==='A'} onClick={()=>audition('A')}>A 原力度</button>
      <button type="button" aria-pressed={busy && side==='B'} disabled={!plan.changes.size}
        onClick={()=>audition('B')}>B 调整后</button>
      <button type="button" disabled={!busy} onClick={stop}>停止试听</button>
      <span aria-live="polite">{stage==='playing' ? side+' 正在试听' : stage==='loading' ? side+' 准备中…' :
        stage==='ended' ? side+' 试听结束' : '只听所选 · 不含静音'}</span>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
