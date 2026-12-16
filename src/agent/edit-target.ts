import type { Project } from '../core/types';

export type AgentTarget =
  | { kind: 'track'; id: string; tick?: number }
  | { kind: 'region'; id: string }
  | { kind: 'audio'; id: string };

// Resolve by ID at click time. Display names, filtered row indices and the current
// multi-selection are not reliable locators. Never copy a session write token.
export function formatAgentTarget(project: Project, target: AgentTarget): string | undefined {
  const region = target.kind === 'region' ? project.regions.find(r => r.id === target.id) : undefined;
  const clip = target.kind === 'audio' ? project.audioClips?.find(c => c.id === target.id) : undefined;
  const trackId = target.kind === 'track' ? target.id : region?.trackId ?? clip?.trackId;
  const index = project.tracks.findIndex(track => track.id === trackId);
  if (index < 0) return;
  const track = project.tracks[index];
  const location = {
    projectId: project.id, projectName: project.name, ppq: project.ppq,
    trackId: track.id, trackName: track.name, trackNumber: index + 1, locked: track.locked,
  };
  let heading: string;
  let data: object;
  if (region) {
    const pattern = project.patterns.find(p => p.id === region.patternId);
    if (!pattern) return;
    const references = project.regions.filter(r => r.patternId === pattern.id).length;
    heading = '样式片段 · 工程 MIDI Tick [' + region.start + ', ' + (region.start + region.length) + ')';
    if (references > 1) heading += ' · 共 ' + references + ' 个片段引用此样式，修改片段源会联动';
    data = {
      ...location, regionId: region.id, regionName: region.name ?? pattern.name,
      patternId: pattern.id, patternName: pattern.name, start: region.start, length: region.length,
      offset: region.offset, loop: region.loop, patternLength: pattern.length,
    };
  } else if (clip) {
    heading = '音频片段 · 工程 MIDI Tick ' + clip.start;
    data = {...location, audioClipId: clip.id, clipName: clip.name, start: clip.start,
      offsetSeconds: clip.offsetSeconds, durationSeconds: clip.durationSeconds};
  } else if (target.kind === 'track') {
    heading = '轨道' + (target.tick === undefined ? '' : ' · 工程 MIDI Tick ' + target.tick);
    data = {...location, tick: target.tick};
  } else return;
  return '【Agent 编辑位置 · ' + heading + '】\n' + JSON.stringify(data);
}
