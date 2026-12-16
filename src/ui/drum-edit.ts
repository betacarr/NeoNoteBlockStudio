import type { DrumHit, DrumMapping, DrumPreset } from '../core/types';
import { uid } from '../core/project';

export function newDrumHit(instrumentId:string): DrumHit {
  return {id:uid(),instrumentId,midi:66,offsetBeats:0,durationBeats:.25,velocity:1};
}

export function independentPreset(preset:DrumPreset): DrumPreset {
  return {...preset, id:uid(), name:preset.name+' · 独立副本',
    mappings:preset.mappings.map(mapping=>({...mapping,id:uid(),
      notes:mapping.notes.map(note=>({...note,id:uid()}))}))};
}

/** Replace just this trigger. Other keys and the source preset stay untouched. */
export function applyDrumRow(presets:DrumPreset[], preset:DrumPreset, mapping:DrumMapping, independent:boolean) {
  const index = preset.mappings.findIndex(m=>m.trigger===mapping.trigger);
  const mappings = preset.mappings.slice();
  mappings[index<0 ? mappings.length : index] = mapping;
  const edited = {...preset,mappings};
  const result = independent ? independentPreset(edited) : edited;
  return {
    presets: independent ? [...presets,result] : presets.map(p=>p.id===preset.id ? result : p),
    presetId:result.id,
  };
}
