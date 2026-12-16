// Small local NBSX illustrating three distinct Delay choices. This is not
// the separate, frozen four-note projection used by the in-dialog reference.
import { writeFile } from 'node:fs/promises';
import { strToU8, zipSync } from 'fflate';

const dest=process.argv[2];
if(!dest||!dest.endsWith('.nbsx'))throw Error('Expected a new .nbsx file name');
const at='2026-12-14T18:00:00.000Z';
const rows=[
  ['独立 · 左右','left-right',60,'#6bade4'],
  ['独立 · 右左','right-left',64,'#dc994d'],
  ['测试边界 · 居中起音','center-left',67,'#9a8dcc'],
];
const p={
  format:'nbsx',version:2,id:'fishbone-sketch',name:'双脊鱼骨 · 在 Delay 中查看布局',author:'NeoNBS',description:'在每条轨的 Delay 面板中点「鱼骨布局预览…」。第三轨展示无法放置的居中湿声。',
  createdAt:at,modifiedAt:at,ppq:960,tempos:[{tick:0,bpm:100}],timeSignatures:[{tick:0,numerator:4,denominator:4}],
  tracks:rows.map(([name,panMode,,color],i)=>({id:'t'+i,name,color,instrumentId:'harp',volume:1,pan:0,
    muted:false,solo:false,locked:false,
    delay:{enabled:true,mode:'tail',timeUnit:'beats',interval:.5,feedback:.75,wet:1,panMode,panAmount:.7,
      attack:0,decay:.25,sustain:.7,release:.5,releaseOffset:0,tail:2}})),
  instruments:[{id:'harp',name:'竖琴',englishName:'Harp',block:'泥土 / 空气',color:'#70bba0',nbsIndex:0,
    rootMidi:66,gmProgram:0,sound:'minecraft:block.note_block.harp'}],
  assets:[],
  patterns:rows.map(([name,,midi],i)=>({id:'p'+i,name,length:3840,
    notes:[{id:'n'+i,tick:0,midi,duration:960,velocity:1,pan:0,detune:0,height:0}]})),
  regions:rows.map((_,i)=>({id:'r'+i,trackId:'t'+i,patternId:'p'+i,start:3840*i,length:3840,offset:0,loop:false})),
  audio:{profileId:'java-1.16.5',sampleRate:48000,masterGain:.4,directional:false,mode:'vanilla'},
};
await writeFile(dest,zipSync({mimetype:strToU8('application/vnd.exnoteblock.project+zip'),
  'project.json':strToU8(JSON.stringify(p))},{mtime:new Date(2026,11,14,12,0,0)}),{flag:'wx'});
