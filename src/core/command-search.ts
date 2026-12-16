import type { NoteRule } from './note-filter';

export type ShapePage = 'ramp'|'contour'|'dynamics'|'trim'|'strum'|'scale'|'release';
export type DurationPage = 'release'|'split'|'glue'|'sustain'|'time'|'reverse';
export type ShapeStart =
  | { mode:Exclude<ShapePage,'release'>; view?:never }
  | { mode:'release'; view:DurationPage };
export type EditorDestination =
  | { command:'note-shape'; start:ShapeStart }
  | { command:'note-filter'; kind:NoteRule['kind'] };
interface MenuItem { command:string; label:string; shortcut?:string; disabled?:boolean; }
interface MenuGroup { label:string; items?:readonly MenuItem[]; command?:string }
export interface CommandMatch extends MenuItem {
  id:string; group:string; hint?:string; destination?:EditorDestination;
}

type Route = { label:string; words:string; destination:EditorDestination };
const shape=(label:string, words:string, start:ShapeStart):Route =>
  ({label,words,destination:{command:'note-shape',start}});
const filter=(label:string, words:string, kind:NoteRule['kind']):Route =>
  ({label,words,destination:{command:'note-filter',kind}});

// These are destinations, never edit commands. They use the very same snapshot,
// validation and explicit Apply as opening the parent dialog from the menu.
const routes:Route[] = [
  shape('力度渐变','渐强 渐弱 velocity ramp crescendo', {mode:'ramp'}),
  shape('多点力度','力度包络 力度曲线 velocity contour', {mode:'contour'}),
  shape('力度动态','压缩 扩展 固定力度 限幅 velocity dynamics compressor', {mode:'dynamics'}),
  shape('修剪同音重叠','重叠修尾 同音修尾 剪短 overlap trim', {mode:'trim'}),
  shape('和弦扫弦','吉他 strum', {mode:'strum'}),
  shape('音高量化','音阶量化 调式 quantize scale', {mode:'scale'}),
  shape('收音与连奏','时值 延长 缩短 统一时值 对齐最晚收音 播放头 legato length', {mode:'release',view:'release'}),
  shape('音符切分','时值 分割 等分 起音 拆音 divide split', {mode:'release',view:'split'}),
  shape('同音粘合','时值 合并音符 黏合 胶水 glue join', {mode:'release',view:'glue'}),
  shape('延音踏板','时值 CC64 踏板转时值 sustain pedal', {mode:'release',view:'sustain'}),
  shape('时间缩放','时值 拉伸 压缩 倍速 变速 stretch scale time', {mode:'release',view:'time'}),
  shape('音序反转','时值 逆行 倒序 起音镜像 reverse', {mode:'release',view:'reverse'}),
  filter('各和弦最高音','旋律 高声部 highest top chord','highest'),
  filter('各和弦最低音','贝斯 低声部 最低声部 bass lowest bottom chord','lowest'),
  filter('与参考音符同音高','相同音高 same pitch','pitch'),
  filter('与参考音符同小节位置','相同位置 同拍 同一拍点 same position','position'),
  filter('音高和力度范围','力度筛选 音区 velocity range','range'),
  filter('超出原版音域','越界 超音域 音符盒范围 NBS 键位 pitch range','block-range'),
  filter('时值范围','长音 短音 duration range','duration'),
  filter('静音状态与零力度','无声 哑音 mute silent zero velocity','mute-state'),
  filter('同片段完全重复的副本','找重 去重 重复音 重复副本 duplicates','duplicates'),
  filter('尾音盖住下一同音','选重叠 拖尾 长尾 long tail','long-tail'),
];

const aliases:Partial<Record<string,string>> = {
  'note-events':'事件列表 事件编辑 时间微调 精确定位 同通道消息 控制器 弯音 Program Change CC64 event list tick',
  'audition-phrase':'单次试听 试听一次 乐句回放 audition selection',
  'search-track':'搜索轨道 轨道搜索 查找轨道 跳到轨道 轨道定位 编号 find search track',
  'edit-time-range':'段落重排 插入空白 留白 合拢 移动段落 复制段落 ripple arrangement',
  'drum-steps':'鼓机 鼓组步进器 节奏网格 drum step sequencer',
  'extract-voice':'拆分声部 提取声部 分离音符 复制到新轨 拆轨 extract voice',
  'join-regions':'片段合并 拼接 join regions',
  'repeat-regions':'片段重复 重复片段 多次复制 repeat regions',
  'repeat-notes':'音符重复 连打 多次复制 repeat notes',
  'unlink-source':'解除链接 独立副本 alias unlink',
  'expand-loop':'循环展开 铺开循环 loop convert',
  'piano-fit-all':'全曲 缩放全部 适配全部 fit all',
  'piano-fit-selection':'缩放选区 适配所选 fit selection',
  'import-nbs-grid':'保留原层 按层导入 NBS 网格导入',
  'transpose-regions':'批量移调 升调 降调 八度 transpose',
  'export':'输出 保存为 音符盒 回声分层 按层导出 MIDI 导出 export',
  'settings':'偏好 快捷键 配置 键位 快捷方式 shortcuts preferences',
  'help':'操作说明 操作指南 上手 帮助 instructions',
};

const hints:Partial<Record<string,string>> = {
  'note-shape':'先在钢琴卷帘选中可编辑音符',
  'note-filter':'先打开 MIDI 片段的钢琴卷帘',
  'note-events':'先打开 MIDI 片段的钢琴卷帘',
  'extract-voice':'先在钢琴卷帘选中可编辑音符',
  'join-regions':'先在编曲区选中至少两个 MIDI 片段',
  'repeat-notes':'先在钢琴卷帘选中可编辑音符',
  'repeat-regions':'先在编曲区选中 MIDI 片段',
  'expand-loop':'先在编曲区选择循环片段',
  'unlink-source':'先在编曲区选择共享片段',
  'audition-phrase':'先选中 MIDI 片段或卷帘中的音符',
  'drum-steps':'请先结束录制',
  'piano-fit-all':'先打开钢琴卷帘',
  'piano-fit-selection':'先在钢琴卷帘选中音符',
};

// Fold full-width letters and numbers used by Chinese input methods. Preserve
// punctuation in accelerator names, e.g. Ctrl+, must not match every shortcut.
const fold=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\.{3}|…/g,'').replace(/\s+/g,'');
export function searchMenuCommands(menus:readonly MenuGroup[], raw:string):CommandMatch[] {
  const query=fold(raw);
  const terms=raw.trim().split(/\s+/).map(fold).filter(Boolean);
  const scored:{entry:CommandMatch; score:number}[]=[];
  const consider=(entry:CommandMatch, words='', name=entry.label)=>{
    const title=fold(name), shortcut=fold(entry.shortcut||''), command=fold(entry.command);
    const path=fold(entry.group+entry.label);
    if (!query) {scored.push({entry,score:0});return;}
    const labels=fold(entry.label+' '+words);
    // Only real menu commands match by bare group or command id. A nested
    // target must match a specific name, synonym or parent label.
    const haystack=entry.destination ? labels : path+' '+command+' '+shortcut+' '+fold(words);
    if (!terms.length || !terms.every(t=>haystack.includes(t))) return;
    const score=title===query||(!entry.destination&&command===query)||shortcut===query ? 0 :
      title.startsWith(query) ? 1 : title.includes(query) ? 2 :
      words.toLowerCase().split(/\s+/).some(w=>fold(w)===query) ? 3 :
      path.includes(query) ? 4 : 5;
    scored.push({entry,score});
  };
  for(const m of menus) for(const item of m.items??(m.command?[{command:m.command,label:m.label}]:[])){
    if(item.command==='command-palette') continue;
    const base:CommandMatch={...item,id:item.command,group:m.label,hint:item.disabled?hints[item.command]:undefined};
    consider(base,aliases[item.command]);
    if (!query) continue;
    for(const route of routes){
      const dest=route.destination;
      if(dest.command!==item.command) continue;
      const middle=dest.command==='note-shape'&&dest.start.mode==='release' ? '时值 › ' : '';
      const suffix=dest.command==='note-shape' ? dest.start.view??dest.start.mode : dest.kind;
      const label=item.label.replace(/…$/,'')+' › '+middle+route.label;
      consider({...base,shortcut:undefined,id:item.command+':'+suffix,label,destination:dest},route.words,route.label);
    }
  }
  return scored.sort((a,b)=>a.score-b.score).map(row=>row.entry);
}
