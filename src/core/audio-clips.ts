import type { Asset, AudioClip, Project } from './types';
import type { AudioAssistResult } from './audio-assist';
import { createTempoMap } from './time';

export const ARRANGEMENT_AUDIO_FORMATS = /\.(wav|flac|ogg|mp3)$/i;
export const AUDIO_DROP_MAX_BYTES = 64 * 1024 ** 2;
export function audioClipEnd(project: Project, clip: AudioClip): number {
  const time = createTempoMap(project);
  return time.tick(time.seconds(clip.start) + clip.durationSeconds);
}
export function validateAudioClips(project: Project, knownIds?:Set<string>): void {
  if (project.audioClips === undefined) return;
  if (!Array.isArray(project.audioClips) || project.audioClips.length > 100000) throw new Error('音频片段数量无效。');
  for (const t of project.tracks) if(t.parentTrackId && (!project.tracks.some(p=>p.id===t.parentTrackId && p.audioGroup && !p.parentTrackId) || t.kind!=='audio'))throw new Error('音频分轨组引用无效。');
  const ids = knownIds ?? new Set([...project.tracks, ...project.patterns, ...project.regions, ...project.assets].map(x => x.id));
  for (const c of project.audioClips) {
    const a = project.assets.find(a => a.id === c.assetId), t = project.tracks.find(t => t.id === c.trackId);
    if (!c || typeof c.id !== 'string' || !c.id || ids.has(c.id) || t?.kind !== 'audio' || !a || typeof c.name !== 'string'
      || !Number.isFinite(c.start) || c.start < 0 || c.start > 1e12 || !Number.isFinite(c.offsetSeconds) || c.offsetSeconds < 0
      || !Number.isFinite(c.durationSeconds) || c.durationSeconds <= 0 || c.durationSeconds > 7200
      || c.muted !== undefined && typeof c.muted !== 'boolean'
      || a.audioFile && c.offsetSeconds + c.durationSeconds > a.audioFile.frames / a.audioFile.sampleRate + 2 / a.audioFile.sampleRate)
      throw new Error('音频片段引用、轨道或播放范围无效。');
    ids.add(c.id);
  }
  if (project.regions.some(r => project.tracks.find(t => t.id === r.trackId)?.kind === 'audio')) throw new Error('音符片段不能放在音频轨道。');
}
export function mergeAudioAssets(project: Project, assets: Asset[]): void {
  for (const asset of assets) {
    const old = project.assets.find(a => a.id === asset.id);
    if (old && JSON.stringify(old) !== JSON.stringify(asset)) throw new Error('音频资源标识冲突，请重新导入。');
    if (!old) project.assets.push(structuredClone(asset));
  }
}
export function appendAudioResult(project: Project, result: AudioAssistResult, start: number, sourceClipId?: string, targetTrackId?:string, selectedRoles?:string[]): AudioClip[] {
  const source = sourceClipId ? project.audioClips?.find(c => c.id === sourceClipId) : undefined;
  if (sourceClipId && (!source || project.tracks.find(t => t.id === source.trackId)?.locked)) throw new Error('源音频片段已改变或锁定，请重新选择。');
  const roles = ['vocals','drums','bass','guitar','piano','other'];
  const stems = source ? result.workspace.stems : [{role:'original',name:result.workspace.name,assetId:result.workspace.sourceAssetId}];
  if (source && (stems.length !== 6 || roles.some(role => stems.filter(s => s.role === role).length !== 1))) throw new Error('尚未得到六个分轨结果，请先完成所选音频的分轨分析。');
  mergeAudioAssets(project, result.assets);
  const clips: AudioClip[] = [];
  const added: Project['tracks'] = [];
  const groupId=source?crypto.randomUUID():undefined;
  if (groupId) added.push({id:groupId,kind:'audio',name:source!.name+' · 分轨组',color:'#72b7bd',instrumentId:project.instruments[0].id,volume:1,pan:0,muted:false,solo:false,locked:false,audioGroup:{sourceClipId:source!.id,collapsed:false}});
  const target=targetTrackId?project.tracks.find(t=>t.id===targetTrackId):undefined;
  if(targetTrackId && (!target || target.kind!=='audio' || target.audioGroup || target.locked)) throw new Error('请选择未锁定的普通音频轨道。');
  if(selectedRoles && (!selectedRoles.length || selectedRoles.some(role=>!roles.includes(role)))) throw new Error('请至少选择一个分轨。');
  for (const stem of stems.filter(s=>!source||!selectedRoles||selectedRoles.includes(s.role))) {
    const trackId = target?.id ?? crypto.randomUUID(), name = source ? stem.name : result.workspace.name;
    if(!target)added.push({id:trackId,kind:'audio',name,color:source?'#72b7bd':'#94bea7',instrumentId:project.instruments[0].id,volume:1,pan:0,muted:false,solo:false,locked:false,...(groupId?{parentTrackId:groupId}:{})});
    const clip:AudioClip = {id:crypto.randomUUID(),trackId,assetId:stem.assetId,name,start:source?.start ?? Math.round(start),offsetSeconds:0,durationSeconds:result.workspace.duration,
      ...(source ? {separation:{role:stem.role,sourceClipId:source.id,model:result.workspace.model.id+'/'+result.workspace.model.version}} : {})};
    (project.audioClips ??= []).push(clip); clips.push(clip);
  }
  if(source) { source.muted=true; source.analysis=structuredClone(result.workspace); const at=project.tracks.findIndex(t=>t.id===source.trackId)+1; project.tracks.splice(at,0,...added); }
  else project.tracks.push(...added);
  return clips;
}
