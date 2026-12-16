import { describe, expect, it } from 'vitest';
import { createProject, newNote, uid, validateProject } from '../src/core/project';
import { applyDrumRow, newDrumHit } from '../src/ui/drum-edit';
import { planPianoView } from '../src/ui/piano-view';
import { gmDrumRows } from '../src/core/gm-percussion';

describe('quick drum mapping edits',()=>{
  const preset = {id:uid(),name:'Kit',mappings:[
    {id:uid(),trigger:38,notes:[{...newDrumHit('snare'),offsetBeats:.125,velocity:.7},newDrumHit('hat')]},
    {id:uid(),trigger:99,notes:[newDrumHit('basedrum')]},
  ]};
  it('forks the entire kit with new IDs and keeps all hit parameters',()=>{
    const original=preset.mappings[0], project=createProject();
    const edited=applyDrumRow([preset],preset,{...original,name:'分层'},true);
    project.drumPresets=edited.presets;
    project.tracks[0].drumPresetId=edited.presetId;
    validateProject(project);
    expect(edited.presets[0]).toBe(preset);
    expect(edited.presets[1].mappings[0].notes[0]).toMatchObject({offsetBeats:.125,velocity:.7});
    expect(edited.presets[1].mappings[1].id).not.toBe(preset.mappings[1].id);
    expect(gmDrumRows(preset)[99].mappingName).toBe('未命名映射');
    expect(gmDrumRows(preset)[38].mappingName).toBe('军鼓');
  });
  it('adds only the selected key to a shared kit',()=>{
    const next=applyDrumRow([preset],preset,{id:uid(),trigger:37,notes:[newDrumHit('hat')]},false);
    expect(next.presetId).toBe(preset.id);
    expect(next.presets).toHaveLength(1);
    expect(next.presets[0].mappings.map(m=>m.trigger)).toEqual([38,99,37]);
    expect(preset.mappings).toHaveLength(2);
  });
  it('keeps fractional heights readable without changing ordinary piano fit',()=>{
    const input={notes:[newNote(0,35),newNote(0,70)],ppq:960,width:720,height:460,zoom:72,mode:'fit' as const};
    expect(planPianoView({...input,drums:true}).rowHeight).toBe(11.5);
    expect(planPianoView({...input,height:160,drums:true}).rowHeight).toBe(11);
    expect(planPianoView({...input,height:160}).rowHeight).toBe(4);
  });
});
