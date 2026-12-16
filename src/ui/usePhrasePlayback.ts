import { useLayoutEffect, useRef, useState } from 'react';
import type { planPhraseAudition } from '../audio/phrase-audition';
import type { Project } from '../core/types';

export interface PhraseOutput {
  native:boolean;
  stop:()=>void;
  sounding:()=>boolean;
  play:(source:Project,preview:Project)=>Promise<void>;
}

type Stage='ready'|'loading'|'playing'|'ended';

/** One outstanding request and one audible preview per modal. Stop invalidates
 * the app's preparation epoch; the ticket also prevents a slow earlier render
 * from changing the UI (including errors) after an edit or an A/B switch. */
export function usePhrasePlayback(output:PhraseOutput,identity:unknown) {
  const [error,setError]=useState(''),[stage,setStage]=useState<Stage>('ready');
  const current=useRef(output);current.current=output;
  const ticket=useRef(0),active=useRef(false);
  function release() {
    ticket.current++;
    if (active.current) current.current.stop();
    active.current=false;
  }
  function stop() {release();setStage('ready');setError('');}
  useLayoutEffect(()=>{
    setStage('ready');setError('');
    return release;
  },[identity]);
  useLayoutEffect(()=>{
    if (stage!=='playing') return;
    const id=window.setInterval(()=>{
      if (!current.current.sounding()) {active.current=false;setStage('ended');}
    },100);
    return ()=>window.clearInterval(id);
  },[stage]);
  async function listen(prepare:()=>ReturnType<typeof planPhraseAudition>) {
    release();
    const request=ticket.current;
    setError('');
    try {
      const {source,preview,voices}=prepare();
      if (!voices) throw new Error('没有可发声的选中音符。静音项与零力度保持静默。');
      active.current=true;setStage('loading');
      await current.current.play(source.project,preview);
      if (request===ticket.current) setStage('playing');
    } catch(e) {
      if (request===ticket.current) {
        release();setStage('ready');setError(e instanceof Error ? e.message : String(e));
      }
    }
  }
  return {stage,error,stop,listen};
}
