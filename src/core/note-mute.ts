import { changeSelectedNotes } from './editor-commands';
import type { MultiRoll } from './multi-roll';
import { noteScopeSource } from './note-filter';
import type { Note,Project } from './types';

/** Muting retains the velocity and the native MIDI pair. The action never
 * writes through to other linked clips or loop repetitions. A true zero
 * velocity may still be unmuted; this does not give it a new velocity. */
export function noteMutePlan(project:Project, primaryId:string, ids:ReadonlySet<string>,
    editable:ReadonlySet<string>, roll?:MultiRoll) {
  if (!ids.size) throw new Error('请先选择音符。');
  const s=noteScopeSource(project,primaryId,ids,editable,roll,true);
  if (s.selected.length!==ids.size)
    throw new Error('选区含无效、锁定、隐藏、裁剪外或关联音符。请重新选择，或先解除共享、展开循环。');
  const mute=s.selected.some(hit=>!hit.note.muted);
  const targets=new Set(ids);
  return {
    mute,
    zero:s.selected.some(hit=>hit.note.velocity===0),
    edit:(notes:Note[])=>changeSelectedNotes(notes,targets,n=>{
      const next={...n};
      if (mute) next.muted=true;
      else delete next.muted;
      return next;
    }),
  };
}
