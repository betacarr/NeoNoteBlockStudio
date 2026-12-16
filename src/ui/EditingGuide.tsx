// Examples are searches, never edits. Route through the current menu, so
// focus, recording, shortcuts and disabled entries remain authoritative.
export function EditingGuide({piano,paletteKey,trackKey,find}:{
  piano:boolean;paletteKey:string;trackKey:string;find:(query:string)=>void;
}) {
  const examples=piano ? ['最高音','超音域','找重','事件表'] : ['找轨道','片段合并','段落重排','回声分层'];
  return <section className="editing-guide" aria-label="编辑速查">
    <div><strong>命令面板</strong>{paletteKey ? <kbd>{paletteKey}</kbd> : '视图 → 命令面板'}
      <strong>定位轨道</strong>{trackKey ? <kbd>{trackKey}</kbd> : '轨道 → 搜索并选择轨道'}</div>
    <div><span>{piano?'钢琴卷帘':'编曲区'} · 点词查用法</span>
      {examples.map(term=><button key={term} type="button" onClick={()=>find(term)}>{term}</button>)}
    </div>
  </section>;
}
