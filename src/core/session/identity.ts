import { uid } from '../project';
import type { Project } from '../types';

export function* projectIds(p: Project): Generator<string> {
  yield p.id;
  for (const list of [
    p.tracks,
    p.patterns,
    p.regions,
    p.instruments,
    p.assets,
    p.audioClips ?? [],
    p.markers ?? [],
    p.sections ?? [],
    p.midi?.conductor ?? [],
  ]) {
    for (const item of list) yield item.id;
  }
  for (const pat of p.patterns) {
    for (const n of pat.notes) yield n.id;
    for (const e of pat.midiEvents ?? []) yield e.id;
  }
  for (const preset of p.drumPresets ?? []) {
    yield preset.id;
    for (const m of preset.mappings) {
      yield m.id;
      for (const n of m.notes) yield n.id;
    }
  }
}
export function idAllocator(p: Project) {
  let used: Set<string> | undefined;
  return () => {
    used ??= new Set(projectIds(p));
    let id: string;
    do {
      id = uid();
    } while (used.has(id));
    used.add(id);
    return id;
  };
}
