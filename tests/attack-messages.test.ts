import { it,expect,describe } from 'vitest';
import { parseMidi } from 'midi-file';
import { MidiTimingBlocked, verifyEditedAttacks } from '../src/core/attack-safety';
import { noteScopeSource } from '../src/core/note-filter';
import { filterMessages,inspectEventMessages } from '../src/core/event-messages';
import { attackMessageDescription,describeAttackMessage,scanAttackMessages,type AttackMessage } from '../src/core/attack-messages';
import { createProject,newTrack,newNote } from '../src/core/project';
import { exportMidi } from '../src/core/midi';
import type { Project,StoredMidiEvent } from '../src/core/types';

const msg=(tick:number,event:StoredMidiEvent['event']):StoredMidiEvent=>({id:'m'+tick,tick,order:tick,event});
const cc=(tick:number,value=127)=>msg(tick,{type:'controller',controllerType:64,channel:13,value,deltaTime:0});
const patch=(tick:number)=>msg(tick,{type:'programChange',programNumber:7,channel:13,deltaTime:0});
function score(){
  const p=createProject();
  p.tracks[0].name='Lead';p.tracks[0].midiChannel=4;
  p.patterns[0].notes=[newNote(960,60,240)];
  p.tracks.push({...newTrack('Hidden',1,'harp'),id:'hidden',midiChannel:4,locked:true,muted:true});
  p.arrangementTrackGroups=[{id:'g',name:'Folded',collapsed:true,trackIds:['hidden']}];
  p.patterns.push({id:'p2',name:'Other',length:960,notes:[]});
  p.regions.push({id:'r2',patternId:'p2',trackId:'hidden',start:480,offset:120,length:840,loop:false});
  return p;
}
function scan(p:Project,first=960) {
  const rows:AttackMessage[]=[];
  scanAttackMessages(p,new Set([p.tracks[0].id]),first,'budget',row=>rows.push(describeAttackMessage(row)));
  return rows;
}
function check(p:Project,operation:'repeat'|'retime'='retime') {
  verifyEditedAttacks(p,{operation,rows:new Set([p.tracks[0].id]),first:960},new Set([p.patterns[0].notes[0].id]));
}

describe('Event List read-only control inspection',()=>{
  function report(p:Project) {
    const visible=new Set([p.tracks[0].id]),ids=new Set([p.patterns[0].notes[0].id]);
    const source=noteScopeSource(p,p.regions[0].id,new Set(),visible,undefined,true);
    return {source,ids};
  }
  it('displays only pertinent hidden channels and distinguishes static patches from earlier retime blockers',()=>{
    const p=score();p.patterns[1].midiEvents=[cc(610),patch(480),cc(0,0),msg(600,{type:'pitchBend',channel:1,value:-23,deltaTime:0})];
    const {source,ids}=report(p);const before=structuredClone(p);
    const a=inspectEventMessages(source,ids);
    expect(a.channels).toEqual([4]);expect(a.first).toBe(960);expect(a.blocked).toBe(3);expect(a.cropped).toBe(1);
    expect(a.rows.map(r=>r.tick)).toEqual([840,960,970,undefined]);
    expect(filterMessages(a,'all',4,true)).toHaveLength(3);
    expect(filterMessages(a,'bend',4,true)[0].label).toBe('弯音 · -23');
    expect(filterMessages(a,'program','all',true)).toEqual([]);
    expect(filterMessages(a,'pedal',1,false)).toEqual([]);
    expect(filterMessages(a,'pedal',4,false)).toHaveLength(2);
    expect(inspectEventMessages(source,ids,720).blocked).toBe(4);
    expect(p).toEqual(before);
    p.tracks[1].midiChannel=3;
    expect(inspectEventMessages(source,ids).rows).toHaveLength(0);
  });
  it('does not expand long loops or expose invalid selections',()=>{
    const p=score();p.patterns[1].midiEvents=[cc(620)];
    Object.assign(p.regions[1],{loop:true,length:960000000});
    const {source,ids}=report(p);
    const a=inspectEventMessages(source,ids);
    expect(a.rows).toHaveLength(1);expect(a.rows[0].occurrences).toBe(1000000);
    expect(()=>inspectEventMessages(source,new Set())).toThrow(/先在事件表/);
    expect(()=>inspectEventMessages(source,new Set(['bogus']))).toThrow(/不可编辑/);
    for (const first of [-1,1.5,NaN,961]) expect(()=>inspectEventMessages(source,ids,first)).toThrow(/检查起点/);
  });
  it('preserves the candidate boundary in a guard failure and never labels same-pitch collisions as controllers',()=>{
    const p=score();p.patterns[1].midiEvents=[patch(480)];
    expect(()=>check(p)).not.toThrow();
    let failure:unknown;
    try {verifyEditedAttacks(p,{rows:new Set([p.tracks[0].id]),first:720,operation:'retime'},new Set());}
    catch(e) {failure=e;}
    expect(failure).toBeInstanceOf(MidiTimingBlocked);expect((failure as MidiTimingBlocked).first).toBe(720);
    const {source,ids}=report(p);
    expect(inspectEventMessages(source,ids,(failure as MidiTimingBlocked).first).rows[0].blocked).toBe(true);
    p.patterns[1].notes=[newNote(740,60,120)];
    expect(()=>check(p)).toThrow(/同通道同音/);
    expect(()=>check(p)).not.toThrow(MidiTimingBlocked);
  });
});

describe('Retiming blockers and their exact sources',()=>{
  it('identifies a hidden CC on the effective output channel, not the stored channel',()=>{
    const p=score();p.patterns[1].midiEvents=[cc(600)];
    const original=structuredClone(p);
    expect(scan(p)[0]).toMatchObject({kind:'pedal',channel:4,ownerId:'hidden',tick:960,sourceTick:600,blocked:true,occurrences:1});
    expect(()=>check(p)).toThrow(/不能只移动音符.*Hidden.*通道 5.*CC64.*127.*tick 960/);
    expect(()=>check(p,'repeat')).toThrow(/不能只重复音符.*Hidden.*tick 960/);
    expect(p).toEqual(original);
    p.tracks[1].midiChannel=1;expect(scan(p)).toEqual([]);expect(()=>check(p)).not.toThrow();
  });
  it('keeps static program exceptions strict, including same tick, aliases and loops',()=>{
    const p=score();p.patterns[1].midiEvents=[patch(599),patch(600)];
    expect(scan(p).map(r=>[r.tick,r.blocked])).toEqual([[959,false],[960,true]]);
    expect(()=>check(p)).toThrow(/Program Change.*tick 960/);
    p.patterns[1].midiEvents.pop();expect(()=>check(p)).not.toThrow();
    p.regions[1].loop=true;expect(()=>check(p)).toThrow(/Program Change.*959/);
    p.regions[1].loop=false;p.regions.push({...p.regions[1],id:'copy',start:2000});
    expect(scan(p).map(r=>r.blocked)).toEqual([false,true]);
    expect(()=>check(p)).toThrow(/tick 2479/);
  });
  it('does not invent a project time for a cropped message or the wrong side of a split',()=>{
    const p=score();p.patterns[1].midiEvents=[cc(80),cc(960,0)];
    expect(scan(p).map(r=>r.tick)).toEqual([undefined,1320]);
    expect(attackMessageDescription(scan(p)[0])).toContain('裁剪区外，源 tick 80');
    p.regions[1].midiEndExclusive=true;
    expect(scan(p).map(r=>r.occurrences)).toEqual([0,0]);
    expect(()=>check(p)).toThrow(/源 tick 80/);
  });
  it('agrees with the emitted MIDI stream on loop count, crop and terminal release',()=>{
    const p=score();p.patterns[1].midiEvents=[cc(0),cc(960,0)];
    Object.assign(p.regions[1],{loop:true,length:2760});
    for(const exclusive of [false,true]) {
      p.regions[1].midiEndExclusive=exclusive;
      const emitted=parseMidi(exportMidi(p).bytes).tracks.flatMap(track=>{
        let at=0;
        return track.flatMap(e=>{at+=e.deltaTime;return e.type==='controller'?[[at,e.channel,e.value]]:[];});
      });
      const result=scan(p);
      for (const [i,value] of [127,0].entries()) {
        const occur=emitted.filter(e=>e[2]===value);
        expect(result[i]).toMatchObject({tick:occur[0][0],lastTick:occur.at(-1)![0],occurrences:occur.length,channel:4});
      }
      expect(result.map(x=>x.occurrences)).toEqual([2,exclusive?2:3]);
    }
  });
  it('reports tempo-independent conductor and port messages without emitting text or SysEx payloads',()=>{
    const p=score();
    p.midi={schema:1,format:1,sourceAssetId:'source',conductor:[
      msg(100,{type:'pitchBend',channel:4,value:670,deltaTime:0}),
      msg(200,{type:'channelAftertouch',channel:4,amount:77,deltaTime:0}),
      msg(300,{type:'noteAftertouch',channel:4,noteNumber:64,amount:55,deltaTime:0}),
      msg(400,{type:'noteOff',channel:4,noteNumber:64,velocity:31,deltaTime:0}),
      msg(500,{type:'portPrefix',port:0,meta:true,deltaTime:0}),
      msg(510,{type:'portPrefix',port:3,meta:true,deltaTime:0}),
      msg(520,{type:'lyrics',meta:true,text:'do not display',deltaTime:0}),
      msg(530,{type:'sysEx',data:[14,55,21],deltaTime:0}),
    ]};
    const rows=scan(p);
    expect(rows.map(x=>x.kind)).toEqual(['bend','pressure','pressure','release','route','route']);
    expect(rows.map(x=>x.label)).toEqual(['弯音 · +670','通道触后 · 77','按键触后 MIDI 64 · 55','独立收音 MIDI 64 · 31','MIDI 端口 · 3','SysEx 系统消息']);
    expect(JSON.stringify(rows)).not.toContain('do not display');
    expect(JSON.stringify(rows)).not.toContain('[14,55,21]');
    expect(()=>check(p)).toThrow(/全局消息.*弯音.*670.*tick 100/);
  });
  it('names both conflicting owners and the release time when an unselected note overlaps',()=>{
    const p=score();p.patterns[1].notes=[newNote(740,60,120)];
    expect(()=>check(p)).toThrow(/MIDI 60.*tick 1100.*Lead.*Hidden.*通道 5.*收音 tick 1200/);
  });
});
