export type Direction = 'L' | 'R';
export interface DryInput {
  id:string; onsetMs:number; pitch:number; instrument:string; dryPan:number; dryAmplitude:number; dryY:number;
}
export interface WetInput { tap:number; onsetMs:number; gain:number; pan:number }
export interface Strike {
  source:string; tap:number; side:'D' | Direction; position:[number,number,number]; instrument:string; pitch:number;
  onsetMs:number; rt:number; buttonGT:number; spineRT:number; phaseRT:number; renewals:number;
  target:number; estimate:number; error:number; dryPan?:number; wire:number;
}
export interface Candidate {
  sourceId:string; tapIndex:number; side:Direction | 'C'; instrument:string; pitch:number; onsetMs:number;
  amplitude:number; previewPan:number; targetRT:number; quantizationMs:number;
}
export interface Branch extends Candidate {
  side:Direction; rt:number; spineRT:number; phaseRT:number; extensionRT:number;
  branchLength:number; estimatedAmplitude:number; amplitudeError:number;
  occupancy:Array<{step:number;role:'extension-repeater'|'phase-repeater'|'endpoint'|'dust'}>;
}
export interface Geometry {
  placed:Branch[];
  skipped:(Candidate & {reason:string})[];
  rejection?:string;
  output?:{
    title:string; hits:Strike[]; startupGT:number;
    cells:Array<{p:[number,number,number]; name:string; properties:Record<string,string>}>;
    button:[number,number,number]; listener:{y:number;z:number;follow:string};
  };
}
export function inspectOnset(note:DryInput,taps:WetInput[],acceptOneBlockDryOffset?:boolean):Geometry;
export function inspectReference():Geometry;
