// Physical model frozen at 9213632ff1ec9ed8e7ffadc8f9dcf282bb79b238.
// Same geometry and cell encoding as the independent projection fixture.
// Exposes in-memory analysis only; the event and block digests are regression
// tested against the isolated vanilla GameTest input. Estimates are NOT SPL.
const SCHEMA='neonbs.fishbone.intermediate/2';
const DEFAULT=Object.freeze({id:'java-1.19.4-lineargain-v1',status:'bytecode-model-not-calibrated',game:'Java 1.19.4 vanilla asset baseline',rtMs:100,gtPerRt:2,calibrationSource:'Installed 1.19.4-Fabric.jar: efa.c(float) AL_LINEAR_DISTANCE / ref 0 / rolloff 1; fxg scale max(volume,1)*asset attenuationDistance; stock note volume 3 + index-3 bit/guitar/harp distance 16 (radius 48). Code model only.',
 spineStepRT:2,phaseRepeaterRT:1,spinePitch:2,originX:-4,wetY:82,spines:Object.freeze({L:-2,R:2}),
 maxBranch:48,minBranch:2,inputStrength:15,extensionRT:1,minX:-1500000,maxX:1500000,minY:-64,maxY:319,listenerY:82,listenerZ:0,
 fitWeight:4,compactWeight:.0015,smoothWeight:.0025,maxStep:6,tolerance:.035,
 distanceLevel:d=>Math.max(0,Math.min(1,1-d/48))});
const finite=(x,tag)=>{if(!Number.isFinite(x))throw Error(tag+' must be finite');return x};
const amplitude=(v,tag)=>{finite(v,tag);if(v<0||v>1)throw Error(tag+' outside [0,1]');return v};
function profile(input={}){
 const p={...DEFAULT,...input,spines:{...DEFAULT.spines,...input.spines}};
 if(p.spineStepRT!==2||p.spinePitch!==2||p.phaseRepeaterRT!==1||p.gtPerRt!==2||p.rtMs!==100)
  throw Error('Only 2 RT spine / 1 RT branch / nominal 20 GT/s is implemented');
 for(const k of ['originX','wetY','maxBranch','minBranch','minX','maxX','minY','maxY','maxStep','inputStrength','extensionRT'])if(!Number.isSafeInteger(p[k]))throw Error('Non-integer placement '+k);
 if(!Number.isSafeInteger(p.spines.L)||!Number.isSafeInteger(p.spines.R)||p.spines.R-p.spines.L<3||p.minBranch<2||p.maxBranch>128||p.inputStrength<1||p.inputStrength>15||p.extensionRT<1||p.extensionRT>4||p.maxBranch<p.minBranch||p.maxStep<0||p.minX>p.maxX||p.minY>p.maxY||p.wetY<p.minY||p.wetY>p.maxY)throw Error('Unsupported physical profile');
 if(!p.id||!['uncalibrated-demo','bytecode-model-not-calibrated','measured'].includes(p.status)||typeof p.distanceLevel!=='function')throw Error('Invalid calibration metadata');
 if(p.status==='bytecode-model-not-calibrated'&&p.id!==DEFAULT.id)throw Error('Unknown bytecode baseline ID');
 if(p.status==='measured'&&(!p.calibrationSource||p.id===DEFAULT.id||typeof input.distanceLevel!=='function'))throw Error('Measured status requires a different ID, calibration source, and supplied calibration function');
 for(const k of ['listenerY','listenerZ','fitWeight','compactWeight','smoothWeight','tolerance'])finite(p[k],k);
 if([p.fitWeight,p.compactWeight,p.smoothWeight,p.tolerance].some(v=>v<0))throw Error('Cannot have negative optimizer weights');
 return p;
}
function canonical(notes,fx){
 const unique=new Set(), dry=[],wet=[];
 if(!Array.isArray(notes)||!fx||typeof fx.enabled!=='boolean')throw Error('Invalid note/effect input');
 if(fx.enabled){
  if(!Array.isArray(fx.route)||fx.route.length>32||!fx.route.every(x=>['L','C','R'].includes(x)))throw Error('Invalid routes');
  finite(fx.intervalMs,'wet interval');if(fx.intervalMs<=0)throw Error('Interval must be positive');
  amplitude(fx.initialAmplitude,'wet initial amplitude');amplitude(fx.feedback,'wet feedback');amplitude(fx.previewSpread,'wet preview spread');
 }
 for(const n of notes){
  if(typeof n.id!=='string'||!n.id||unique.has(n.id))throw Error('Source IDs must be unique nonempty strings');unique.add(n.id);
  if(!Number.isSafeInteger(n.pitch)||n.pitch<0||n.pitch>24||typeof n.instrument!=='string'||!n.instrument)throw Error('Invalid noteblock sound at '+n.id);
  finite(n.onsetMs,'dry time');if(n.onsetMs<0)throw Error('Negative onset');
  const pan=finite(n.dryPan,'dry pan');if(Math.abs(pan)>1)throw Error('Dry pan must be in [-1,1]');
  if(!Number.isSafeInteger(n.dryY))throw Error('Dry Y must be integer');
  const d={kind:'dry',id:n.id,sourceId:n.id,instrument:n.instrument,pitch:n.pitch,onsetMs:n.onsetMs,pan,amplitude:amplitude(n.dryAmplitude,'dry amplitude'),y:n.dryY};dry.push(d);
  if(fx.enabled)fx.route.forEach((side,i)=>{
   const delta=finite((i+1)*fx.intervalMs,'wet relative time');
   wet.push({kind:'wet',id:JSON.stringify([n.id,i+1]),sourceId:n.id,instrument:n.instrument,pitch:n.pitch,tapIndex:i+1,side,
    onsetMs:finite(n.onsetMs+delta,'wet time'),offsetMs:delta,amplitude:fx.initialAmplitude*Math.pow(fx.feedback,i),
    previewPan:side==='L'?-fx.previewSpread:side==='R'?fx.previewSpread:0});
  });
 }
 return {schema:SCHEMA,dry,wet};
}
const compare=(a,b)=>a.onsetMs-b.onsetMs||(a.sourceId<b.sourceId?-1:a.sourceId>b.sourceId?1:0)||a.tapIndex-b.tapIndex;

/* Straight corridor, separately track the remaining integer dust power. Input is a
   configured known initial dust power at the first wire after the spine. A repeater
   only starts if the preceding cell still supplies power, and restores strength 15. */
function branchStages(length,phase,p){
 let power=p.inputStrength, endsPowered=false, extra=0;
 const cells=[];
 for(let i=1;i<=length;i++){
  if(i===length){
   // Source may be an adjacent repeater, or the final dust must retain power.
   endsPowered=(i===1 || cells.at(-1).role==='dust' && cells.at(-1).strength>=1 ||
               ['phase-repeater','extension-repeater'].includes(cells.at(-1).role));
   cells.push({step:i,role:'endpoint'});break;
  }
  if(i===1&&phase){
   cells.push({step:i,role:'phase-repeater',delayRT:p.phaseRepeaterRT});power=15;continue;
  }
  if(power===0){
   cells.push({step:i,role:'extension-repeater',delayRT:p.extensionRT});extra+=p.extensionRT;power=15;continue;
  }
  cells.push({step:i,role:'dust',strength:power});power--;
 }
 return {endsPowered,phaseRT:phase?p.phaseRepeaterRT:0,extensionRT:extra,totalBranchRT:(phase?p.phaseRepeaterRT:0)+extra,cells};
}
function build(notes,fx,opts){
 return solve(canonical(notes,fx),opts);
}
// The production Delay engine supplies its own envelope and exact offsets.
// Reuse the validated geometry instead of approximating these as a simple repeat.
function solve(c,opts){
 const p=profile(opts), skipped=[], placed=[];
 const reservations={L:new Map(),R:new Map()}, last={};
 for(const e of c.wet.slice().sort(compare)){
  const requestedRT=e.onsetMs/p.rtMs,targetRT=Math.round(requestedRT);
  const q={...e,requestedRT,targetRT,quantizationMs:targetRT*p.rtMs-e.onsetMs};
  const skip=(reason,other)=>skipped.push({...q,reason,...(other?{conflictsWith:other.id}:{} )});
  if(!Number.isSafeInteger(targetRT)){skip('outside-grid');continue}
  if(e.side==='C'){skip('center-wet-needs-separate-coupling');continue}
  if(p.status==='bytecode-model-not-calibrated'&&!['bit','guitar','harp'].includes(e.instrument)){skip('unknown-asset-attenuation');continue}
  const spineZ=p.spines[e.side], dir=e.side==='L'?-1:1, prior=last[e.side], options=[], unconstrained=[];
  let hasTime=false,hasBound=false,hit;
  for(let length=p.minBranch;length<=p.maxBranch;length++){
    const z=spineZ+dir*length,distance=Math.hypot(p.wetY-p.listenerY,z-p.listenerZ);
    for(const phase of [false,true]){
      const stage=branchStages(length,phase,p);
      if(!stage.endsPowered)continue;
      const spineRT=targetRT-stage.totalBranchRT, x=p.originX+Math.floor(spineRT/p.spineStepRT)*p.spinePitch;
      const estimated=amplitude(p.distanceLevel(distance,{route:e.side,instrument:e.instrument,x,y:p.wetY,z,rt:targetRT,listener:{x,y:p.listenerY,z:p.listenerZ}}),'calibration result');
      if(phase===false)unconstrained.push(estimated);
      if(spineRT<0||spineRT%p.spineStepRT!==0)continue;
      hasTime=true;
      if(!Number.isSafeInteger(x)||x<p.minX||x>p.maxX)continue;
      hasBound=true;
      const taken=reservations[e.side].get(x);
      if(taken){hit??=taken;continue}
      if(prior&&x<=prior.x)continue;
      const continuing=prior?.sourceId===e.sourceId, jump=continuing?Math.abs(length-prior.branchLength):0;
      if(continuing&&(jump>p.maxStep||(e.amplitude<=prior.amplitude&&length<prior.branchLength)))continue;
      const error=estimated-e.amplitude;
      const cost=p.fitWeight*error*error+p.compactWeight*length+p.smoothWeight*jump*jump;
      options.push({spineRT,x,z,length,distance,estimated,error,cost,stage});
    }
  }
  if(!options.length){
    skip(hit?(hit.rt===targetRT?'same-time-same-spine':'same-column-different-phase'):!hasTime?'unreachable-timing-budget':!hasBound?'outside-grid':'monotonic-topology-conflict',hit);
    continue;
  }
  // Lower error overall, then prefer fewer active stages, then shorter branch + earlier signed X.
  options.sort((a,b)=>Math.abs(a.cost-b.cost)>1e-12?a.cost-b.cost:a.stage.extensionRT-b.stage.extensionRT||a.length-b.length||a.x-b.x);
  const r=options[0], lo=Math.min(...options.map(x=>x.estimated)),hi=Math.max(...options.map(x=>x.estimated)),
   worldLo=Math.min(...unconstrained),worldHi=Math.max(...unconstrained);
  const out=e.amplitude<lo-1e-9||e.amplitude>hi+1e-9;
  const status=out?(e.amplitude>=worldLo-1e-9&&e.amplitude<=worldHi+1e-9?'outside-timing-or-topology-level-range':'outside-level-range'):Math.abs(r.error)>p.tolerance?'level-approximated':'within-model-tolerance';
  const event={...q,status,rt:r.spineRT+r.stage.totalBranchRT,gt:targetRT*p.gtPerRt,spineRT:r.spineRT,
   phaseRT:r.stage.phaseRT,extensionRT:r.stage.extensionRT,totalBranchRT:r.stage.totalBranchRT,
   x:r.x,y:p.wetY,z:r.z,spineZ,distance:r.distance,branchLength:r.length,
   estimatedAmplitude:r.estimated,amplitudeError:r.error,reachableLevel:[lo,hi],unconstrainedLevel:[worldLo,worldHi],
   endpoints:{start:{x:r.x,y:p.wetY,z:spineZ},end:{x:r.x,y:p.wetY,z:r.z}},
   occupancy:r.stage.cells.map(v=>({...v,x:r.x,y:p.wetY,z:spineZ+dir*v.step}))};
  placed.push(event);reservations[e.side].set(event.x,event);last[e.side]=event;
 }
 const max=(xs,attr)=>xs.reduce((m,x)=>Math.max(m,Math.abs(x[attr])),0);
 return {schema:SCHEMA,physicalStatus:'geometry-and-power-budget-only—not-placeable-block-export',calibration:{id:p.id,status:p.status,game:p.game,source:p.calibrationSource??null,listenerMode:'follows-x',listenerY:p.listenerY,listenerZ:p.listenerZ},powerBudget:{inputStrength:p.inputStrength,maxDustAtFullStrength:15,minExtensionRT:p.extensionRT,spineStepRT:p.spineStepRT},dry:c.dry,wet:c.wet,layout:{dryLane:{state:'independent-intent-only',events:c.dry},wetSpines:{L:{z:p.spines.L,y:p.wetY},R:{z:p.spines.R,y:p.wetY}},placed,skipped},validation:{maxAbsAmplitudeError:max(placed,'amplitudeError'),maxAbsTimingErrorMs:Math.max(max(placed,'quantizationMs'),max(skipped,'quantizationMs')),unrealizedWetCount:skipped.length}};
}
function inspectBranch(length,phase=false,opts){const p=profile(opts);if(!Number.isSafeInteger(length)||length<p.minBranch||length>p.maxBranch)throw Error('unsupported length');return branchStages(length,phase,p)}

const ground=82, DRY=-3, rails={L:-5,R:5};
const toneBase={harp:'dirt',guitar:'white_wool',bit:'emerald_block'};
const material={L:'light_blue_concrete',R:'orange_concrete',D:'white_concrete',bus:'stone_bricks'};
const opts={
  originX:0, wetY:ground, listenerY:ground, listenerZ:0, spines:rails,
  maxBranch:42,maxStep:42,fitWeight:100,compactWeight:0.0001,smoothWeight:0,
};
const dirs={west:[-1,0],east:[1,0],north:[0,-1],south:[0,1]};
const key=(x,y,z)=>x+','+y+','+z;
const fail=(code,details='')=>{throw new Error(code+(details?' · '+details:''))};
const requireOk=(value,code,details)=>{if(!value)fail(code,details)};
function compile(song,plan){
  const {notes,fx}=song;
  requireOk(Array.isArray(notes)&&notes.length>0&&notes.length<=32,'expected-1-to-32-dry-notes');
  requireOk(fx?.enabled&&Array.isArray(fx.route)&&fx.route.length>0,'expected-active-delay');
  if(fx.route.includes('C'))fail('center-wet-needs-separate-coupling','居中回声没有独立耦合结构');
  requireOk(['L','R'].every(side=>fx.route.includes(side)),'requires-both-wet-spines');
  if(plan.layout.skipped.length)fail('unplaced-wet',plan.layout.skipped.map(x=>x.id+':'+x.reason).join(', '));
  const height=notes[0].dryY-ground;
  requireOk(height>=0&&height<=9,'dry-height-outside-feed-budget');
  requireOk(notes.every(n=>n.dryY-ground===height),'one-dry-lane-height-only');
  const dry=[];
  for(const n of plan.dry){
    requireOk(n.onsetMs%100===0,'dry-not-on-100ms-grid',n.id);
    requireOk(n.amplitude>0,'zero-level-not-physical',n.id);
    // Pan is not a portable absolute distance. Non-centre dry requests must
    // explicitly opt into one-block lateral movement (direction only).
    requireOk(n.pan===0||song.acceptOneBlockDryOffset===true,'dry-pan-needs-explicit-side-only',n.id);
    const z=Math.sign(n.pan),rt=n.onsetMs/100,phase=rt%2===1;
    const branch=inspectBranch(z-DRY,phase,opts);
    const predicted=DEFAULT.distanceLevel(Math.hypot(height,z));
    requireOk(Math.abs(predicted-n.amplitude)<=DEFAULT.tolerance,'dry-level-height-mismatch',n.id);
    dry.push({...n,side:'D',rt,x:rt-branch.totalBranchRT,z,spineZ:DRY,spineRT:rt-branch.totalBranchRT,
      phaseRT:branch.phaseRT,extensionRT:branch.extensionRT,estimatedAmplitude:predicted,
      amplitudeError:predicted-n.amplitude,occupancy:branch.cells.map(cell=>({...cell,
        x:rt-branch.totalBranchRT,y:n.y,z:DRY+cell.step}))});
  }
  const events=[...dry,...plan.layout.placed];
  for(const e of events){
    requireOk(Number.isSafeInteger(e.rt)&&e.rt<=115&&e.rt>=0,'outside-short-test-window',e.id);
    requireOk(e.rt*100===e.onsetMs,'wet-not-on-100ms-grid',e.id);
    requireOk(e.amplitude>0&&Math.abs(e.amplitudeError)<=DEFAULT.tolerance,
      'level-outside-model-tolerance',e.id+': '+e.amplitudeError);
    requireOk(e.x===e.spineRT&&e.x%2===0&&e.rt===e.x+e.phaseRT+e.extensionRT,'inconsistent-phase',e.id);
  }
  const grid=new Map(),at=(x,y,z)=>grid.get(key(x,y,z));
  function put(x,y,z,name,owner,properties={}){
    requireOk([x,y,z].every(Number.isSafeInteger),'non-integer-coordinate');
    const k=key(x,y,z);
    if(grid.has(k))fail('block-overlap',k+': '+grid.get(k).owner+' / '+owner);
    grid.set(k,{x,y,z,name:'minecraft:'+name,properties,owner});
  }
  function place(x,y,z,name,owner,properties={},base=material[owner]){
    put(x,y-1,z,base,owner);put(x,y,z,name,owner,properties);
  }
  function wire(x,y,z,owner){place(x,y,z,'redstone_wire',owner,{power:'0'});}
  function diode(x,y,z,owner,back,delay){
    place(x,y,z,'repeater',owner,{facing:back,powered:'false',locked:'false',delay:String(delay)});
  }
  // A single floor button feeds each lane through an identical 1 RT input
  // diode. Dust stair up to the separate dry height costs power, not time.
  const bus=-2-height;
  const start={x:bus-1,y:ground,z:0};
  place(start.x,start.y,start.z,'stone_button','bus',{face:'floor',facing:'east',powered:'false'});
  for(let z=rails.L;z<=rails.R;z++)wire(bus,ground,z,'bus');
  for(const side of ['D','L','R']){
    const z=side==='D'?DRY:rails[side],y=side==='D'?ground+height:ground;
    const lane=events.filter(e=>e.side===side);
    const maxX=Math.max(...lane.map(e=>e.x));
    requireOk(new Set(lane.map(e=>e.x)).size===lane.length,'same-column-conflict',side);
    requireOk(1+Math.abs(z)+height<=15,'unpowered-input',side);
    for(let i=1;i<=height;i++)wire(bus+i,ground+(side==='D'?i:0),z,side);
    diode(-1,y,z,side,'west',1);
    // Full opaque blocks, not dust, at the taps. The preceding repeater
    // strongly powers them. Thus the first dust on every rib really is 15.
    for(let x=0;x<=maxX;x++){
      if(x%2)diode(x,y,z,side,'west',2);
      else place(x,y,z,material[side],side);
    }
    for(const e of lane)for(const cell of e.occupancy){
      const {x,y,z,role}=cell;
      if(role==='dust')wire(x,y,z,side);
      else if(role==='phase-repeater'||role==='extension-repeater')
        diode(x,y,z,side,side==='L'?'south':'north',cell.delayRT);
      else if(role==='endpoint')place(x,y,z,'note_block',side,{instrument:e.instrument,note:String(e.pitch),powered:'false'},toneBase[e.instrument]);
      else fail('unsupported-cell',role);
    }
  }
  // Litematica may paste without neighbor updates; encode the stable wire
  // shape, including the stair and the opposite arm of a one-ended wire.
  for(const w of grid.values()){
    if(w.name!=='minecraft:redstone_wire')continue;
    const {x,y,z}=w, state=w.properties;
    for(const [d,[dx,dz]] of Object.entries(dirs)){
      const n=at(x+dx,y,z+dz), up=at(x+dx,y+1,z+dz),down=at(x+dx,y-1,z+dz);
      const same=n?.name==='minecraft:redstone_wire'||n?.name==='minecraft:stone_button'||
        (n?.name==='minecraft:repeater'&&Math.abs(dirs[n.properties.facing][0])===Math.abs(dx));
      state[d]=same?'side':up?.name==='minecraft:redstone_wire'?'up':
        !n&&down?.name==='minecraft:redstone_wire'?'side':'none';
    }
    const ew=state.east!=='none'||state.west!=='none',ns=state.north!=='none'||state.south!=='none';
    for(const [d,[dx]] of Object.entries(dirs))if(!(dx?ns:ew)&&state[d]==='none')state[d]='side';
  }
  const positions=[...grid.values()];
  const offset=Object.fromEntries(['x','y','z'].map(k=>[k,Math.min(...positions.map(b=>b[k]))]));
  const local=({x,y,z})=>[x-offset.x,y-offset.y,z-offset.z];
  const cells=positions.map(b=>({p:local(b),name:b.name,properties:b.properties}));
  const hits=events.sort((a,b)=>a.rt-b.rt||a.side.localeCompare(b.side)).map(e=>({
    source:e.sourceId,tap:e.tapIndex??0,side:e.side,position:local(e),instrument:e.instrument,pitch:e.pitch,
    onsetMs:e.onsetMs,rt:e.rt,buttonGT:2+2*e.rt,spineRT:e.spineRT,phaseRT:e.phaseRT,renewals:e.extensionRT,
    target:e.amplitude,estimate:e.estimatedAmplitude,error:e.amplitudeError,
    dryPan:e.kind==='dry'?e.pan:undefined,
    wire:e.occupancy.filter(c=>c.role==='dust').length,
  }));
  requireOk(hits.length===notes.length*(1+fx.route.length),'incomplete-plan');
  return {schema:'neonbs.fishbone.physical-demo/1',title:song.title||'Three-rail fishbone',
    inputSchema:plan.schema,game:'Java 1.19.4',worldDataVersion:3337,button:local(start),startupGT:2,
    listener:{follow:'x at each onset, facing east',z:-offset.z,y:ground-offset.y},
    assumptions:['follows-x point listener, integer RT grid','linear distance proxy at radius 48, not a measured level',
      'wet side only; dry pan if opted in uses signed one-block shift, not exact stereo angle'],
    hits,cells};
}

// Read-only API: no input paths, file reader/writer, editor state, or playback.
// The two sources below both feed the same double-spine solver AND physical
// builder. Failed geometry stays inspectable without inventing any blocks.
function inspect(song, plan) {
  const {layout:{placed,skipped}}=plan;
  try {
    return {placed, skipped, output:compile(song,plan)};
  } catch(error) {
    return {placed, skipped, rejection:error.message.split(' · ')[0]};
  }
}

export function inspectOnset(note,taps,acceptOneBlockDryOffset=false) {
  requireOk(note.onsetMs===0&&taps.length>0&&taps.length<=32,'invalid-window');
  const data=canonical([note],{enabled:false});
  for(const {tap,onsetMs,gain,pan} of taps) {
    requireOk(Number.isSafeInteger(tap)&&tap>0&&Math.abs(pan)<=1&&onsetMs>0,'invalid-tap');
    const side=pan<0?'L':pan>0?'R':'C';
    data.wet.push({kind:'wet',id:JSON.stringify([note.id,tap]),sourceId:note.id,
      instrument:note.instrument,pitch:note.pitch,tapIndex:tap,side,
      onsetMs:finite(onsetMs,'time'),offsetMs:onsetMs,
      amplitude:amplitude(gain,'level'),previewPan:pan});
  }
  return inspect({notes:[note],fx:{enabled:true,route:data.wet.map(e=>e.side)},acceptOneBlockDryOffset},solve(data,opts));
}

// This isolated score is also the reference used to verify the physical
// projection in a Java 1.19.4 development GameTest. Never edit the user song.
export function inspectReference() {
  const song={
    "title": "三轨鱼骨 · 晚风",
    "notes": [
      {
        "id": "phrase-1",
        "onsetMs": 0,
        "pitch": 6,
        "instrument": "harp",
        "dryPan": 0,
        "dryAmplitude": 0.875,
        "dryY": 88
      },
      {
        "id": "phrase-2",
        "onsetMs": 800,
        "pitch": 10,
        "instrument": "guitar",
        "dryPan": 0,
        "dryAmplitude": 0.875,
        "dryY": 88
      },
      {
        "id": "phrase-3",
        "onsetMs": 1600,
        "pitch": 13,
        "instrument": "bit",
        "dryPan": 0,
        "dryAmplitude": 0.875,
        "dryY": 88
      },
      {
        "id": "phrase-4",
        "onsetMs": 2400,
        "pitch": 18,
        "instrument": "harp",
        "dryPan": 0,
        "dryAmplitude": 0.875,
        "dryY": 88
      }
    ],
    "fx": {
      "enabled": true,
      "route": [
        "L",
        "R",
        "L",
        "R"
      ],
      "intervalMs": 300,
      "initialAmplitude": 0.75,
      "feedback": 0.75,
      "previewSpread": 0.7
    }
  };
  return inspect(song,build(song.notes,song.fx,opts));
}
