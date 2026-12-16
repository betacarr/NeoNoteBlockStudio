import { describe,it,expect } from 'vitest';
import { commandAdvice } from '../src/core/command-advice';
import { searchMenuCommands } from '../src/core/command-search';
import { commandForShortcut,displayShortcut,inspectShortcuts } from '../src/core/shortcuts';

const menus=[
  {label:'文件',items:[{command:'export',label:'导出 NBS / MIDI / 音频…'}]},
  {label:'编辑',items:[
    {command:'note-shape', label:'音符整形…',shortcut:'Ctrl+Alt+P'},
    {command:'note-filter',label:'按条件选择音符…'},
    {command:'delete',label:'删除所选',shortcut:'Delete'},
    {command:'repeat-notes',label:'多次重复音符…'},
  ]},
  {label:'视图',items:[
    {command:'command-palette',label:'命令面板…',shortcut:'Ctrl+Shift+P'},
    {command:'note-events',label:'音符事件表…'},
    {command:'piano-fit-all',label:'显示全部音符'},
  ]},
  {label:'设置',command:'settings'},
] as const;

describe('editing command search',()=>{
  it('lists the existing commands in menu order, without nested clutter or recursive launch',()=>{
    expect(searchMenuCommands(menus,' ' ).map(row=>row.id)).toEqual(
      ['export','note-shape','note-filter','delete','repeat-notes','note-events','piano-fit-all','settings']);
    expect(searchMenuCommands(menus,'命令面板')).toEqual([]);
    expect(searchMenuCommands(menus,'没有这个命令')).toEqual([]);
  });
  it('uses exact names, ids and actual assignments, including full-width typing',()=>{
    for(const [input,id] of [['设置','settings'],['SETTINGS','settings'],['audio 没有',''],
      ['midi 导出','export'],['CTRL+Ａｌｔ+P','note-shape'],['Ctrl+Shift+P',''],['编辑 删除','delete'],
      ['note-events','note-events'],['显示全部','piano-fit-all'],['快捷键','settings'],['同通道消息','note-events']])
      expect(searchMenuCommands(menus,input)[0]?.id??'',input).toBe(id);
  });
  it('deep links to exactly twelve shaping pages and ten note rules, without fake inherited shortcuts',()=>{
    const shape=searchMenuCommands(menus,'音符整形');
    const filters=searchMenuCommands(menus,'按条件选择音符');
    expect(shape[0].id).toBe('note-shape');
    expect(filters[0].id).toBe('note-filter');
    const all=[...shape,...filters].filter(r=>r.destination);
    expect(all).toHaveLength(22);
    expect(new Set(all.map(r=>r.id)).size).toBe(22);
    for(const row of all) expect(row.shortcut).toBeUndefined();
    expect(searchMenuCommands(menus,'ＣＣ６４')[0].destination)
      .toEqual({command:'note-shape',start:{mode:'release',view:'sustain'}});
    expect(searchMenuCommands(menus,'legato')[0].destination)
      .toEqual({command:'note-shape',start:{mode:'release',view:'release'}});
    expect(searchMenuCommands(menus,'时值 反转')[0].destination)
      .toEqual({command:'note-shape',start:{mode:'release',view:'reverse'}});
    expect(searchMenuCommands(menus,'吉他')[0].destination)
      .toEqual({command:'note-shape',start:{mode:'strum'}});
    expect(searchMenuCommands(menus,'超音域')[0].destination)
      .toEqual({command:'note-filter',kind:'block-range'});
    expect(searchMenuCommands(menus,'最高音')[0].destination)
      .toEqual({command:'note-filter',kind:'highest'});
  });
  it('explains every editor destination without changing scope or executing an edit',()=>{
    const rows=['音符整形','按条件选择音符'].flatMap(query=>searchMenuCommands(menus,query)).filter(r=>r.destination);
    const lines=rows.map(commandAdvice);
    expect(lines).toHaveLength(22);
    expect(new Set(lines).size).toBe(22);
    for(const row of rows) {
      const note=commandAdvice(row)!;
      expect(note.length).toBeGreaterThan(10);
      expect(note.includes('只改选区')).toBe(row.command==='note-filter');
      expect(commandAdvice({...row,disabled:true})).toBeUndefined();
    }
    const tip=(word:string)=>commandAdvice(searchMenuCommands(menus,word)[0]);
    expect(tip('最高音')).toMatch(/各片段.*各音色.*同刻/);
    expect(tip('找重')).toMatch(/不跨轨/);
    expect(tip('超音域')).toMatch(/不自动升降/);
    expect(tip('CC64')).toMatch(/确认转换.*CC64/);
    expect(tip('回声分层')).toContain('NBSX');
    expect(tip('不存在')).toBeUndefined();
    expect(tip('删除所选')).toContain('不是删除整条轨道');
  });
  it('never resurrects missing commands or loosens permissions when the context changes',()=>{
    expect(searchMenuCommands([menus[0]],'连奏')).toHaveLength(0);
    const limited=[{label:'编辑',items:[{command:'note-shape',label:'音符整形…',disabled:true}]},menus[2]];
    const matches=searchMenuCommands(limited,'CC64');
    expect(matches[0]).toMatchObject({disabled:true,command:'note-shape'});
    expect(matches[0].hint).toContain('选中');
    expect(matches[1].command).toEqual('note-events');
    expect(matches[1].disabled).toBeFalsy();
  });
  it('retains existing custom chords, offers portable defaults and detects explicit conflicts',()=>{
    for (const platform of ['win32','darwin']) for(const preset of ['logic','nbs','fl'] as const){
      const key='Ctrl+Shift+P';
      const defaults=inspectShortcuts(preset,{},platform);
      expect(commandForShortcut(key,defaults.effective,platform)).toBe('command-palette');
      expect(displayShortcut(key,platform)).toBe((platform==='win32'?'Ctrl':'Cmd')+'+Shift+P');
      const custom=inspectShortcuts(preset,{'note-shape':key},platform);
      expect(custom.valid).toBe(true);
      expect(custom.effective['command-palette']).toBe('');
      expect(commandForShortcut(key,custom.effective,platform)).toBe('note-shape');
      const conflict=inspectShortcuts(preset,{'note-shape':key,'command-palette':key},platform);
      expect(conflict.valid).toBe(false);
      expect(commandForShortcut(key,conflict.effective,platform)).toBeUndefined();
      expect(inspectShortcuts(preset,{'command-palette':''},platform).effective['command-palette']).toBe('');
    }
  });
});
