import type { CommandMatch, DurationPage, ShapePage } from './command-search';
import type { NoteRule } from './note-filter';

// Explain the scope and consequence, not just the menu label. These strings
// must never grant access, dispatch commands or replace disabled-state hints.
const shaping:Record<ShapePage|DurationPage,string>={
  ramp:'按起音位置渐强或渐弱。数值是增减的百分点，不是目标力度。',
  contour:'设置多个控制点，预览选中音符的强弱起伏。',
  dynamics:'压缩或拉开力度差，也可以限制范围或统一力度。',
  trim:'缩短盖住下一同音的音尾，不删除起音。',
  strum:'让和弦依次起音。默认至少三个不同音高，可选双音。',
  scale:'把音高移入指定音阶，不把节奏对齐网格。',
  release:'调整收音，不移动起音。可统一音长或让相邻音连奏。',
  split:'把长音切成多次起音，保留最初起音和最后收音。',
  glue:'只连接同片段中首尾相接的所选同音，保留空隙和叠音。',
  sustain:'先查踏板影响。确认转换会把对应的 CC64 消息换成音符时值。',
  time:'从首个所选起音一起缩放。选 50% 即双速，不改工程曲速。',
  reverse:'反转起音顺序或镜像整段音长，不倒放采样。',
};
const filters:Record<Exclude<NoteRule['kind'],'any'>,string>={
  highest:'各片段、各音色分别选同刻的最高音，跳过鼓组。',
  lowest:'各片段、各音色分别选同刻的最低音，跳过鼓组。',
  pitch:'先选参考音符，再匹配它们的 MIDI 音高。',
  position:'按参考音符的拍号、拍位和拍内偏移查找，不自动吸附。',
  range:'同时限定音高和力度范围。',
  'block-range':'按实际乐器找越界旋律音，不自动升降八度。',
  duration:'按 tick 设定时值上下限。',
  'mute-state':'区分静音标记、零力度和所在片段或轨道的状态。',
  duplicates:'只选同片段内完全相同的额外副本，不跨轨去重。',
  'long-tail':'找尾音盖住后续同音的位置，同时起音不算。',
};
const advice:Partial<Record<string,string>>={
  'note-filter':'确认范围和匹配数后应用，只改变音符选区。',
  'note-shape':'先预览所选音符，再按「应用」写入；每次应用可单独撤销。',
  'note-events':'用轨名、MIDI 60 或 @960 查音，选中后再查同通道消息或微调时间。',
  'search-track':'输入轨名、组名或 #24。确定后定位一轨并清空原片段和音符选区。',
  'edit-time-range':'按标尺循环范围重排所有轨道，隐藏轨、曲速和拍号也会跟随。',
  'drum-steps':'选一个鼓组片段，按页画鼓点、改力度或试听，应用后才写入。',
  'extract-voice':'复制会保留原音；分离会将选中的音符从原片段移走。',
  'join-regions':'同轨片段分别合并，保留中间的空白和同时起音。',
  'repeat-regions':'按片段外沿或标尺循环范围重复整组选区，保留轨间错位。',
  'repeat-notes':'把新音符加在各自的原片段里，不重复整个片段。',
  'unlink-source':'让选中的片段独立。片段内部的循环仍然联动。',
  'expand-loop':'把各遍起音展开在同一个片段内，便于单独修改某一遍。',
  'piano-fit-all':'只缩放当前卷帘。想看全曲，先在编曲区选好所有目标片段。',
  'piano-fit-selection':'只缩放到所选音符，不改变音符或选区。',
  'import-nbs-grid':'按原谱的每拍格数导入。要逐层修改，请勾选「保留原始分层」。',
  'export':'NBS 可把启用的 Delay 分层写出。需要保留效果器参数时另存 NBSX。',
  'quantize':'直接按网格量化所选起音。要微调强度或摇摆，请用检查器。',
  'select-cycle-notes':'只选循环范围内的起音，不包含右端点。',
  'delete':'删除当前编辑区的所选内容，不是删除整条轨道。',
  'delete-track':'目标是整条轨道，不是当前选中的音符或片段。',
};
export function commandAdvice(row?:CommandMatch):string|undefined {
  if(!row||row.disabled) return;
  const d=row.destination;
  if(d?.command==='note-shape') return shaping[d.start.view??d.start.mode];
  if(d?.command==='note-filter'&&d.kind!=='any') return filters[d.kind]+'只改选区。';
  return advice[row.command];
}
