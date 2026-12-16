import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopAPI } from '../src/core/types';

function listen<T extends unknown[]>(channel:string,callback:(...args:T)=>void){
  const listener=(_event:Electron.IpcRendererEvent,...args:T)=>callback(...args);
  ipcRenderer.on(channel,listener);return ()=>ipcRenderer.removeListener(channel,listener);
}
const api: DesktopAPI = {
  agent:{
    bindProject:(sessionId,projectId,filePath)=>ipcRenderer.invoke('agent:project',sessionId,projectId,filePath),
    status:()=>ipcRenderer.invoke('agent:status'),enable:on=>ipcRenderer.invoke('agent:enable',on),revoke:()=>ipcRenderer.invoke('agent:revoke'),
    chooseOutput:()=>ipcRenderer.invoke('agent:output-directory'),setRenderLimit:s=>ipcRenderer.invoke('agent:render-limit',s),
    onStatus:cb=>listen('agent:status',cb),onRequest:cb=>listen('agent:request',cb),onActivity:cb=>listen('agent:activity',cb),claim:(t,s)=>ipcRenderer.invoke('agent:claim',t,s).then(Boolean),
    reply:(t,r)=>ipcRenderer.invoke('agent:reply',t,r).then(Boolean),changed:e=>{void ipcRenderer.invoke('agent:changed',e);},
    output:(t,p,n,b)=>ipcRenderer.invoke('agent:output',t,p,n,b),banks:()=>ipcRenderer.invoke('soundfont:list'),
    bank:id=>ipcRenderer.invoke('soundfont:read',id),addBank:source=>ipcRenderer.invoke('soundfont:add',source)
  },
  recordDiagnostic: (input, requestId) => ipcRenderer.invoke('diagnostics:record', input, requestId),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
  openLogsFolder: () => ipcRenderer.invoke('diagnostics:open-folder'),
  onDiagnosticRequest: callback => listen('diagnostics:capture', callback),
  platform: process.platform,
  audioModelStatus: () => ipcRenderer.invoke('audio-model:status'),
  downloadAudioModel: request => ipcRenderer.invoke('audio-model:download', request),
  cancelAudioModel: id => ipcRenderer.invoke('audio-model:cancel', id),
  chooseAudioAssistInput: purpose => ipcRenderer.invoke('audio-assist:choose-input', purpose),
  openDroppedAudio: file => {
    const target = webUtils.getPathForFile(file);
    return target ? ipcRenderer.invoke('audio-assist:open-dropped', target) : Promise.resolve(null);
  },
  resolveAudioAsset: file => ipcRenderer.invoke('audio-asset:resolve', file),
  exportAudioRegions: request => ipcRenderer.invoke('audio-asset:export-regions', request),
  relinkAudioAsset: file => ipcRenderer.invoke('audio-asset:relink', file),
  audioAssistStatus: mode => ipcRenderer.invoke('audio-assist:status', mode),
  startAudioAssist: request => ipcRenderer.invoke('audio-assist:start', request),
  cancelAudioAssist: id => ipcRenderer.invoke('audio-assist:cancel', id),
  onAudioAssistProgress(callback) { const listener = (_event: Electron.IpcRendererEvent, progress: import('../src/core/audio-assist').AudioAssistProgress) => callback(progress); ipcRenderer.on('audio-assist:progress', listener); return () => ipcRenderer.removeListener('audio-assist:progress', listener); },
  openFile: kind => ipcRenderer.invoke('file:open', kind),
  enterWorkspace: () => ipcRenderer.invoke('workspace:entered'),
  copyCommunityNumber: () => ipcRenderer.invoke('community:copy-number'),
  copyAgentTarget: text => ipcRenderer.invoke('workspace:copy-agent-target', text),
  recentProjects: {
    list: () => ipcRenderer.invoke('recent:list'),
    remember: file => ipcRenderer.invoke('recent:remember', file),
    forget: file => ipcRenderer.invoke('recent:forget', file),
    open: file => ipcRenderer.invoke('recent:open', file),
  },
  openDroppedProject: file => { const target = webUtils.getPathForFile(file); return target ? ipcRenderer.invoke('file:open-dropped-project', target) : Promise.resolve(null); },
  inspectFlpSamples: (sourcePath, samples) => ipcRenderer.invoke('flp:inspect-samples', sourcePath, samples),
  saveFile: (name, bytes, path) => ipcRenderer.invoke('file:save', { name, bytes, path }),
  discoverMinecraft: () => ipcRenderer.invoke('minecraft:discover'),
  selectMinecraftRoot: () => ipcRenderer.invoke('minecraft:select-root'),
  loadMinecraft: (root, index, version) => ipcRenderer.invoke('minecraft:load', { root, index, version }),
  autosave: project => ipcRenderer.invoke('project:autosave', project),
  recover: () => ipcRenderer.invoke('project:recover'),
  clearRecovery: projectId => ipcRenderer.invoke('project:clear-recovery', projectId),
  rendererReady: () => ipcRenderer.invoke('renderer:ready'),
  onOpenFile(callback) { const listener = (_event: Electron.IpcRendererEvent, file: { name: string; path: string; bytes: Uint8Array }) => callback(file); ipcRenderer.on('file:open-request', listener); return () => ipcRenderer.removeListener('file:open-request', listener); },
  renderNative: request => ipcRenderer.invoke('audio:render', request),
  notifyDirty: dirty => ipcRenderer.invoke('project:dirty', dirty),
  closeAfterSave: quit => ipcRenderer.invoke('window:close-saved', quit),
  onMenu(callback) { const listener = (_event: Electron.IpcRendererEvent, command: string) => callback(command); ipcRenderer.on('menu', listener); return () => ipcRenderer.removeListener('menu', listener); },
};
contextBridge.exposeInMainWorld('desktop', api);
