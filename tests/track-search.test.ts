import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/project';
import { indexTracks, searchTracks, trackResultWindow } from '../src/core/track-search';
import { commandForShortcut,inspectShortcuts,shortcutForEvent } from '../src/core/shortcuts';

function sample() {
  const p=createProject();
  const names=['Piano 3','Violin I','Violin II','Viola','Viola','Concert Bass','Kit','Drum bus','Overhead'];
  p.tracks=names.map((name,i)=>({...p.tracks[0],name,id:'t'+i}));
  p.tracks[3].instrumentId='bell';
  p.tracks[4].locked=true;
  p.tracks[5].muted=true;
  p.tracks[6].drumPresetId='kit';
  Object.assign(p.tracks[7],{kind:'audio',audioGroup:{sourceClipId:'stem',collapsed:true}});
  Object.assign(p.tracks[8],{kind:'audio',parentTrackId:'t7'});
  p.arrangementTrackGroups=[
    {name:'高音弦乐',id:'violins',collapsed:true,trackIds:['t1','t2']},
    {name:'中低音弦乐',id:'lower',collapsed:false,trackIds:['t3','t4','t5']},
  ];
  return p;
}

describe('track search and navigation',()=>{
  it('uses real project numbers even with folder rows; exact numbers outrank name substrings',()=>{
    const p=sample(), before=structuredClone(p), index=indexTracks(p);
    expect(index).toHaveLength(9);
    expect(searchTracks(index,'3').map(row=>row.name)).toEqual(['Violin II','Piano 3']);
    expect(searchTracks(index,'＃０３').map(row=>row.id)).toEqual(['t2']);
    expect(searchTracks(index,'#0')).toEqual([]);
    expect(searchTracks(index,'#3 #6')).toEqual([]);
    expect(searchTracks(index,'#03 violin').map(row=>row.id)).toEqual(['t2']);
    expect(searchTracks(index,'3')[0].blocked).toContain('高音弦乐');
    expect(p).toEqual(before);
  });
  it('supports duplicate names, full-width characters, instrument, group and state searches',()=>{
    const p=sample(), index=indexTracks(p);
    expect(searchTracks(index,'  ＶｉＯｌａ   ').map(row=>row.number)).toEqual([4,5]);
    expect(searchTracks(index,'弦乐 Bell').map(row=>row.id)).toEqual(['t3']);
    expect(searchTracks(index,'Viola 锁定')[0]).toMatchObject({number:5,locked:true,blocked:undefined});
    expect(searchTracks(index,'静音 bass')[0]).toMatchObject({number:6,muted:true});
    expect(searchTracks(index,'鼓组').map(row=>row.id)).toEqual(['t6']);
    expect(searchTracks(index,'Audio overhead')[0].blocked).toContain('Drum bus');
    expect(searchTracks(index,'Audio')[0].sound).toBe('音频组');
    expect(searchTracks(index,'').map(row=>row.id)).toEqual(p.tracks.map(track=>track.id));
  });
  it('explains exclusions from a sound filter before folder restrictions; reopening releases only that block',()=>{
    const p=sample(), index=indexTracks(p,'bell');
    expect(index.filter(row=>!row.blocked).map(row=>row.number)).toEqual([4]);
    expect(index[1].blocked).toContain('音色筛选');
    expect(indexTracks(p,'__audio__').filter(row=>!row.blocked).map(row=>row.number)).toEqual([8]);
    p.arrangementTrackGroups![0].collapsed=false;
    p.tracks[7].audioGroup!.collapsed=false;
    expect(indexTracks(p).filter(row=>row.blocked)).toHaveLength(0);
    expect(index[1].blocked).toContain('音色筛选');
  });
  it('keeps virtual list results bounded and the active option accessible off screen',()=>{
    expect(trackResultWindow(0,12,265,0)).toEqual([]);
    expect(trackResultWindow(2,0,300,0)).toEqual([0,1]);
    const a=trackResultWindow(20000,380000,266,19999);
    expect(a).toContain(19999);expect(a).toContain(10000);expect(a.length).toBeLessThan(16);
    expect(new Set(a).size).toBe(a.length);
    expect(trackResultWindow(3,380000,266,1)).toEqual([1]);
  });
  it('binds an optional primary+Alt+T without displacing pre-existing actions or accepting AltGr',()=>{
    for (const platform of ['win32','darwin']) for(const preset of ['logic','nbs','fl'] as const) {
      const key='Ctrl+Alt+T';
      const defaults=inspectShortcuts(preset,{},platform);
      expect(defaults.valid).toBe(true);
      expect(commandForShortcut(key,defaults.effective,platform)).toBe('search-track');
      const custom=inspectShortcuts(preset,{'note-events':key},platform);
      expect(custom.valid).toBe(true);
      expect(custom.effective['search-track']).toBe('');
      expect(commandForShortcut(key,custom.effective,platform)).toBe('note-events');
      const e={key:'t',code:'KeyT',metaKey:platform==='darwin',ctrlKey:platform==='win32',altKey:true,shiftKey:false};
      expect(shortcutForEvent(e,platform)).toBe(key);
      expect(shortcutForEvent({...e,getModifierState:(name:string)=>name==='AltGraph'},platform)).toBeUndefined();
    }
  });
});
