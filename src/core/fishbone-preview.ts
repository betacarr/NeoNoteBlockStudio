import { previewDelayTaps } from './delay';
import { loopNoteCycles } from './expansion';
import { inspectOnset, inspectReference } from './fishbone-engine.mjs';
import type { Branch, DryInput, Geometry, Strike } from './fishbone-engine.mjs';
import { INSTRUMENTS, noteName } from './instruments';
import type { MultiRoll } from './multi-roll';
import { createTempoMap } from './time';
import type { Note, Project, Region, Track } from './types';

export interface FishboneSelection {
  track:Track; region?:Region; firstNote?:Note;
  multi?:MultiRoll; selectedNotes:ReadonlySet<string>;
}
interface Occurrence { note:Note; tick:number; label:string; track:Track }
export interface FishbonePreview {
  label:string; issue?:string; geometry?:Geometry; note?:DryInput;
  autoHeight?:boolean; tick?:number; directionOnly?:boolean; panAmount?:number;
}

/** Choose exactly one played occurrence without flattening or sorting an
 * entire arrangement. A selected (including linked/looped) note has priority
 * over the first onset of a region. Never substitute a different voice. */
function resolveOccurrence(project:Project, s:FishboneSelection):Occurrence|string {
  const {track,region,multi,firstNote,selectedNotes}=s;
  if(track.kind==='audio') return '音频轨没有音符盒起音。';
  if(track.muted || (project.tracks.some(t=>t.solo)&&!track.solo)) return '当前轨已静音，或不在独奏范围内。';
  if(track.drumPresetId) return '鼓组映射可能从单个按键派生多个音色，这里暂不拆分。';
  let wanted=firstNote?.id, target=region?.trackId===track.id?region:undefined, exactCycle:number|undefined;
  if(multi && selectedNotes.size){
    for(const id of selectedNotes){
      const hit=multi.byId.get(id);
      if(hit?.source.track.id===track.id){
        wanted=hit.original.id; target=hit.source.region; exactCycle=hit.cycle; break;
      }
    }
    if(exactCycle===undefined) return '选中的音符不在当前轨，请点选要查看的那一轨。';
  }
  if(target?.muted) return '当前片段已静音，未替换成其他片段。';
  const patterns=new Map(project.patterns.map(p=>[p.id,p]));
  const candidates=target?[target]:project.regions.filter(r=>r.trackId===track.id);
  let match:Occurrence|undefined;
  for(const r of candidates){
    const pattern=patterns.get(r.patternId);
    if(!pattern||r.muted||r.trackId!==track.id||match&&r.start>match.tick) continue;
    for(const note of pattern.notes){
      if(wanted && note.id!==wanted || note.muted) continue;
      const {first,last}=r.loop ? loopNoteCycles(note.tick,pattern.length,r.offset,r.length):{first:0,last:0};
      const cycle=exactCycle??first, local=note.tick+cycle*pattern.length-r.offset;
      if(cycle<first || cycle>last || local<0 || local>=r.length) continue;
      const tick=r.start+local;
      if(match && (tick>match.tick || tick===match.tick&&note.midi>=match.note.midi)) continue;
      match={note,tick,track,label:(wanted?'选中原音':target?'片段首音':'轨道首音')+
        (r.loop?' · 循环第 '+(cycle+1)+' 轮':'')+' · '+noteName(note.midi)};
    }
  }
  return match ?? (wanted?'选中的音符已静音或不在片段可播放范围内。':'这里没有可预览的原音，请选一条有音符的轨道。');
}

const reason:Record<string,string>={
  'center-wet-needs-separate-coupling':'居中湿声需要独立耦合，双湿脊不能摆放。请改用独立左右，且摆幅不为零。',
  'requires-both-wet-spines':'只有一侧湿声。请延长尾音，让左、右至少各有一次回声。',
  'same-time-same-spine':'同一湿脊有两声同时到达。',
  'same-column-different-phase':'两个支路占用同一列，无法独立触发。',
  'unreachable-timing-budget':'触发前没有足够的中继补偿时间。',
  'outside-grid':'位置超出当前网格。',
  'monotonic-topology-conflict':'无法在同侧继续铺设独立支路。',
  'dry-height-outside-feed-budget':'干声高度超出这版可用的 0–9 格。',
  'dry-pan-needs-explicit-side-only':'干声无法精确还原连续声像。可选择只按方向偏移一格，湿声不变。',
  'dry-level-height-mismatch':'可用高度无法逼近干声力度，误差超过 3.5 个百分点。',
  'outside-short-test-window':'回声超过单音预览的 11.5 秒范围。',
  'wet-not-on-100ms-grid':'回声不在 100 ms 红石刻上。表中给出相邻刻的时间差，未移动实际起音。',
  'level-outside-model-tolerance':'支路无法逼近目标力度，误差超过 3.5 个百分点。',
  'same-column-conflict':'同一条脊的出线位置冲突。',
  'unpowered-input':'入口红石信号不足。',
  'block-overlap':'结构方块发生重叠。',
  'unplaced-wet':'有湿声找不到可用的支路。',
};
export const explainLayout=(code:string)=>reason[code]??'结构检查未通过，不能完整放置。';
const notices={
  disabled:'当前轨的 Delay 已旁路。启用后可查看当前音符。',
  silent:'回声力度或每次保留为零，当前没有湿声。',
  invalid:'请检查 Delay 参数和原音时长。',
  short:'尾音太短，没有产生湿声。请缩短间隔或延长尾音。',
  limit:'回声数量过多，请增大间隔或缩短尾音。',
};

export function previewFishbone(project:Project,s:FishboneSelection,directionOnly=false):FishbonePreview {
  let result:FishbonePreview={label:s.track.name};
  const reject=(issue:string)=>({...result,issue});
  try {
    const o=resolveOccurrence(project,s);
    if(typeof o==='string') return reject(o);
    const {note,tick,track}=o, effect=track.delay;
    result={label:track.name+' · '+o.label,tick};
    if(!effect?.enabled) return reject(notices.disabled);
    if(!effect.panMode||effect.panMode==='relative')
      return reject('跟随原音会把干声声像带入湿声。请在 Delay 里选择「独立 · 左右」或「独立 · 右左」。');
    const id=note.instrumentId??track.instrumentId;
    const voice=project.instruments.find(i=>i.id===id), base=INSTRUMENTS.find(i=>i.id===id);
    if(!voice||!base||!['harp','guitar','bit'].includes(id)||voice.assetId||voice.nbsIndex!==base.nbsIndex||
      voice.rootMidi!==base.rootMidi||voice.sound!==base.sound)
      return reject('未验证这个音色的方块与距离模型。目前仅支持原版竖琴、吉他和方波。');
    const pitch=note.midi-voice.rootMidi+12;
    if(!Number.isInteger(pitch)||pitch<0||pitch>24||note.detune!==0)
      return reject('音高超出原版音符盒 0–24，或带有微调。没有自动移调。');
    const dryPan=Math.max(-1,Math.min(1,track.pan+note.pan)), gain=track.volume*note.velocity;
    if(!(gain>0&&gain<=1)) return reject('当前轨音量 × 原音力度超出可表示范围（大于 0，不超过 100%）。');
    const timing=createTempoMap(project), start=timing.seconds(tick);
    const duration=effect.timeUnit==='beats'?note.duration/project.ppq:timing.seconds(tick+note.duration)-start;
    const plan=previewDelayTaps(effect,duration,0);
    if(plan.state!=='ready') return reject(notices[plan.state]);
    if(plan.taps.length>32) return reject('单音超过 32 次回声，暂不支持完整排布；未截断回声。');
    const taps=plan.taps.map(tap=>{
      const seconds=effect.timeUnit==='seconds'?tap.elapsed:timing.seconds(tick+tap.elapsed*project.ppq)-start;
      // Remove sub-nanosecond FP residue, never snap intentional delays to a redstone tick.
      return {tap:tap.tap,onsetMs:Math.round(seconds*1e9)/1e6,gain:gain*tap.factor,pan:tap.pan};
    });
    // A nonzero note height is explicit. Otherwise solve for a legal dry
    // height and let the physical builder check the resulting gain error.
    const h=note.height || Math.min(9,Math.round((1-gain)*48));
    if(!Number.isInteger(h)||h<0||h>9) return reject(reason['dry-height-outside-feed-budget']);
    const input:DryInput={id:note.id,onsetMs:0,instrument:voice.id,pitch,dryY:82+h,dryPan,dryAmplitude:gain};
    const geometry=inspectOnset(input,taps,directionOnly);
    const code=geometry.rejection==='unplaced-wet'?geometry.skipped[0]?.reason??geometry.rejection:geometry.rejection;
    return {...result,geometry,note:input,autoHeight:note.height===0,directionOnly,panAmount:effect.panAmount,
      label:result.label+' · '+voice.name,issue:code?explainLayout(code):undefined};
  } catch {
    return reject('音符时间或几何参数不适用于此模型，未生成部分结构。');
  }
}
export function referenceFishbone():FishbonePreview {
  const geometry=inspectReference();
  return {label:'晚风 · 4 个原音 / 16 次回声',geometry,panAmount:.7,
    issue:geometry.rejection?explainLayout(geometry.rejection):undefined};
}

export interface FishboneRow {
  key:string; source:string; tap:number; side:'D'|'L'|'R'|'C';
  onsetMs:number; target:number; estimate?:number; branch?:Branch;
  hit?:Strike; problem?:string; drift?:number;
}
export function fishboneRows(view:FishbonePreview) {
  const {geometry:g,note}=view;
  if(!g) return [];
  const rows:FishboneRow[]=[];
  const key=(source:string,tap:number)=>JSON.stringify([source,tap]);
  if(g.output){
    const branches=new Map(g.placed.map(b=>[key(b.sourceId,b.tapIndex),b]));
    return g.output.hits.map(hit=>({
      key:key(hit.source,hit.tap),source:hit.source,tap:hit.tap,side:hit.side,
      onsetMs:hit.onsetMs,target:hit.target,estimate:hit.estimate,hit,branch:branches.get(key(hit.source,hit.tap)),
    } as FishboneRow));
  }
  // Incomplete data is diagnostic only. No guessed cell list or coordinates.
  if(note) rows.push({key:key(note.id,0),source:note.id,tap:0,side:'D',onsetMs:0,target:note.dryAmplitude});
  for(const b of [...g.placed,...g.skipped]){
    const row:FishboneRow={key:key(b.sourceId,b.tapIndex),source:b.sourceId,tap:b.tapIndex,
      side:b.side,onsetMs:b.onsetMs,target:b.amplitude,drift:b.quantizationMs};
    if('reason' in b) row.problem=explainLayout(b.reason);
    else {
      row.branch=b;row.estimate=b.estimatedAmplitude;
      if(b.targetRT>115) row.problem=reason['outside-short-test-window'];
      else if(b.quantizationMs!==0) row.problem=reason['wet-not-on-100ms-grid'];
      else if(Math.abs(b.amplitudeError)>.035) row.problem=reason['level-outside-model-tolerance'];
    }
    rows.push(row);
  }
  return rows.sort((a,b)=>a.onsetMs-b.onsetMs||a.tap-b.tap);
}
