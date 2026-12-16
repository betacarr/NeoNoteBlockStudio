import { arrangementGroupMembers } from './arrangement-track-groups';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { audioTrackParents } from './audio-clips';
import { filterTracks } from './track-filter';
import type { Project } from './types';

export interface TrackHit {
  id:string; number:number; name:string; group:string; sound:string;
  blocked?:string; locked:boolean; muted:boolean; search:string;
}
const normalize=(value:string)=>value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');

/** Use project indices, exactly like the track header. Folder placeholders,
 * collapsed lanes and display filters never renumber the surviving tracks. */
export function indexTracks(project:Project, filter=''):TrackHit[] {
  const visible=arrangementTrackVisibility(project,filter).visible;
  const filtered=new Set(filterTracks(project.tracks,filter).map(t=>t.id));
  const groups=new Map(arrangementGroupMembers(project).flatMap(g=>g.trackIds.map(id=>[id,g] as const)));
  const sounds=new Map(project.instruments.map(s=>[s.id,s]));
  return project.tracks.map((track,i)=>{
    const number=i+1, group=groups.get(track.id);
    const parents=track.parentTrackId ? audioTrackParents(project.tracks,track).reverse() : [];
    const folded=group?.collapsed ? group : parents.find(p=>p.audioGroup?.collapsed);
    const name=track.name.trim() || '未命名轨道';
    const path=group?.name??parents.map(p=>p.name).join(' › ');
    const instrument=sounds.get(track.instrumentId);
    const sound=track.kind==='audio' ? track.audioGroup?'音频组':'音频' :
      track.drumPresetId ? '鼓组' : instrument?.name || track.instrumentId;
    const aliases=track.kind==='audio' ? 'audio' : track.drumPresetId ? 'drums MIDI' :
      'MIDI '+(instrument?.englishName??'')+' '+track.instrumentId;
    const blocked=visible.has(track.id) ? undefined :
      !filtered.has(track.id) ? '当前音色筛选隐藏了这条轨道。请先清除筛选。' :
      folded ? '请先展开「'+folded.name+'」再定位。' : '轨道当前不可见。';
    return {id:track.id,number,name,group:path,sound,blocked,locked:track.locked,muted:track.muted,
      search:normalize([name,path,sound,aliases,track.locked?'锁定 locked':'',track.muted?'静音 muted':''].join(' '))};
  });
}

export function searchTracks(index:readonly TrackHit[], query:string):readonly TrackHit[] {
  const term=normalize(query);
  if (!term) return index;
  const words=term.split(' ');
  const terms=words.map(word=>/^#\d+$/.test(word)?Number(word.slice(1)):word);
  const number=/^\d+$/.test(term) ? Number(term) : undefined;
  const ranked:{row:TrackHit;score:number}[]=[];
  for(const row of index){
    const exactNumber=row.number===number;
    if(!exactNumber && !terms.every(word=>typeof word==='number' ?
      row.number===word : row.search.includes(word))) continue;
    const name=normalize(row.name);
    const score=exactNumber ? 0 : name===term ? 1 : name.startsWith(term) ? 2 : name.includes(term) ? 3 : 4;
    ranked.push({row,score});
  }
  return ranked.sort((a,b)=>a.score-b.score).map(item=>item.row);
}

// Keep the aria-activedescendant in the DOM when manually scrolling a long
// result list. Track counts can be in the thousands after layered NBS import.
export const TRACK_HIT_HEIGHT=38;
export function trackResultWindow(count:number, top:number, height:number, active:number) {
  const size=TRACK_HIT_HEIGHT;
  const first=Math.max(0,Math.floor(top/size)-3);
  const end=Math.min(count,Math.ceil((top+height)/size)+3);
  const indices=Array.from({length:Math.max(0,end-first)},(_,i)=>first+i);
  if(active>=0 && active<count) {
    if(active<first) indices.unshift(active);
    else if(active>=end) indices.push(active);
  }
  return indices;
}
