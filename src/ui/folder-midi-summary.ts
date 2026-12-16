import type { Pattern, Region } from '../core/types';
import type { ArrangementNoteIndex } from './arrangement-note-index';
import { regionPreviewGeometry } from './arrangement-preview';

type Source = { region: Region; pattern: Pattern; index: ArrangementNoteIndex };
type Span = { x: number; width: number };
export const FOLDER_MIDI_PITCH_BANDS = 12;
/** Display ink only. No notes are created, mirrored across a loop boundary by
 * the renderer, or changed in the arrangement project. */
export function folderMidiGeometry(sources: readonly Source[], viewport: {left:number;width:number;scale:number}) {
  const {left,width,scale}=viewport;
  const clips:Span[]=[], starts:number[]=[], notes:(Span&{band:number})[]=[];
  if (![left,width,scale].every(Number.isFinite) || width<=0 || scale<=0) return {clips,starts,notes};
  const stride=2, bins=Math.ceil(width/stride), end=left+width;
  const clipInk=new Uint8Array(bins), startInk=new Uint8Array(bins), bands=Array.from({length:FOLDER_MIDI_PITCH_BANDS},()=>new Uint8Array(bins));
  let low=127, high=0;
  for(const {index} of sources){ low=Math.min(low,index.lowPitch);high=Math.max(high,index.highPitch); }
  if(high-low<6){low-=3;high+=3;}
  const mark=(line:Uint8Array,a:number,b:number)=>{
    const first=Math.max(0, Math.floor(a/stride)), last=Math.min(bins,Math.ceil(b/stride));
    if(last>first)line.fill(1,first,last);
  };
  for(const {region,pattern,index} of sources){
    const x=region.start*scale, fullWidth=region.length*scale;
    const a=Math.max(left,x),b=Math.min(end,x+fullWidth);
    if(b<=a)continue;
    mark(clipInk,a-left,b-left);
    if(x>=left && x<end)startInk[Math.floor((x-left)/stride)]=1;
    const {notes:visible}=regionPreviewGeometry(pattern,region,{offset:a-x,width:b-a,regionWidth:fullWidth},index);
    for(const note of visible){
      const band=Math.max(0,Math.min(FOLDER_MIDI_PITCH_BANDS-1,Math.round((high-note.midi)*(FOLDER_MIDI_PITCH_BANDS-1)/Math.max(1,high-low))));
      mark(bands[band],a-left+note.x,a-left+note.x+note.width);
    }
  }
  function runs(line:Uint8Array,visit:(segment:Span)=>void){
    for(let i=0;i<bins;i++){
      if(!line[i])continue;const first=i;
      while(i+1<bins&&line[i+1])i++;
      visit({x:first*stride,width:Math.min(width,(i+1)*stride)-first*stride});
    }
  }
  runs(clipInk,s=>clips.push(s));
  for(let i=0;i<bins;i++)if(startInk[i])starts.push(i*stride);
  bands.forEach((line,band)=>runs(line,s=>notes.push({...s,band})));
  return {clips,starts,notes};
}
