import { noteName } from './instruments';
import type { NoteScope, NoteScopeSource } from './note-filter';

export type EventRow=NoteScopeSource['hits'][number];
export const EVENT_SORTS={time:'起音先后',pitch:'音高从低到高',velocity:'力度从强到弱',duration:'时值从长到短'} as const;
export type EventSort=keyof typeof EVENT_SORTS;
export interface EventQuery { scope:NoteScope; sort:EventSort; search:string }
export interface EventSelection { ids:ReadonlySet<string>; active:number; anchor:number }

const normalize=(v:string)=>v.toLowerCase().replaceAll('♯','#').trim().replace(/\s+/g,' ');
const pitches=Array.from({length:128},(_,key)=>normalize(noteName(key)));

/** Cache labels once per region, not once per note in a long piano roll. */
export function noteEventIndex(source:NoteScopeSource) {
  const {project}=source;
  const tracks=new Map(project.tracks.map((t,i)=>[t.id,i]));
  const patterns=new Map(project.patterns.map(p=>[p.id,p.name]));
  const regions=new Map(project.regions.map((r,i)=>{
    const name=r.name || patterns.get(r.patternId) || '未命名片段';
    const index=tracks.get(r.trackId) ?? -1;
    const search=normalize((project.tracks[index]?.name ?? '')+' '+name);
    return [r.id,{name,track:index,order:i,search}];
  }));
  return {source,regions};
}
export type NoteEventIndex=ReturnType<typeof noteEventIndex>;

/** Always use occurrence IDs in a multi-roll. Identical pitch/tick pairs are
 * distinct rows, even on the same track. Sorting must never mutate a pattern. */
export function noteEventRows(index:NoteEventIndex,{scope,sort,search}:EventQuery) {
  const {source,regions}=index, q=normalize(search);
  const midi=/^(?:midi\s*)?(\d{1,3})$/.exec(q);
  const numeric=/^@(\d+)$/.exec(q);
  const pitch=/^[a-g]#?-?\d+$/.test(q) ? pitches.indexOf(q) : undefined;
  const tokens=q.split(' ');
  const matching=new Set<string>();
  if (q && !midi && !numeric && pitch===undefined)
    for (const [id,row] of regions) if (tokens.every(s=>row.search.includes(s))) matching.add(id);
  const base=scope==='selection' ? source.selected : source.hits;
  const result=base.filter(({note,tick,region})=>{
    if (scope==='primary' && region!==source.primary) return false;
    if (!q) return true;
    if (numeric) return tick===Number(numeric[1]);
    if (midi) return note.midi===Number(midi[1]);
    if (pitch!==undefined) return note.midi===pitch;
    return matching.has(region.id);
  });
  return result.sort((a,b)=>{
    const first=sort==='velocity' ? b.note.velocity-a.note.velocity : sort==='duration' ? b.note.duration-a.note.duration :
      sort==='pitch' ? a.note.midi-b.note.midi : 0;
    if (first || a.tick!==b.tick) return first || a.tick-b.tick;
    const x=regions.get(a.region.id)!,y=regions.get(b.region.id)!;
    return x.track-y.track || x.order-y.order || a.note.midi-b.note.midi;
  });
}

export function nearestEvent(rows:readonly EventRow[],tick:number) {
  let best=-1, distance=Infinity;
  for (const [i,row] of rows.entries()) {
    const delta=Math.abs(row.tick-tick);
    if (delta<distance || delta===distance && row.tick<rows[best].tick) {best=i;distance=delta;}
  }
  return best;
}

/** The dialog owns a draft selection. Commit only via checkedSelection on
 * close; changing the filter resets this draft to prevent hidden edits. */
export function selectEventRows(rows:readonly EventRow[],previous:EventSelection,active:number,range=false,toggle=false):EventSelection {
  if (!Number.isInteger(active) || !rows[active]) return previous;
  const anchor=range && rows[previous.anchor] ? previous.anchor : active;
  const ids=new Set(toggle ? previous.ids : []);
  const id=rows[active].note.id;
  if (!range && toggle && ids.has(id)) ids.delete(id);
  else for (let i=Math.min(active,anchor);i<=Math.max(active,anchor);i++) ids.add(rows[i].note.id);
  return {active,anchor,ids};
}

export const EVENT_HEIGHT=30;
export function visibleEvents(count:number,top:number,height:number) {
  const first=Math.max(0,Math.min(count,Math.floor(top/EVENT_HEIGHT))-4);
  const end=Math.min(count,Math.ceil((top+height)/EVENT_HEIGHT)+4);
  return {first,end};
}
