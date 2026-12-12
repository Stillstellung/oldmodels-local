// SPDX-License-Identifier: GPL-3.0-only
// Breeding operations adapted from Joel Simon's Ganbreeder (see LICENSE.upstream).
import type { RunRequest } from '../../lib/client';

export type GanbreederParameters = Extract<RunRequest['parameters'], {model_id:'ganbreeder'}>;
export type Parent = {runId:string; imageUrl:string; parameters:GanbreederParameters};
export const MAX_PARENTS = 8;
export const MAX_CLASSES = 64;
export type ClassGene = {class_id:number; weight:number};
export type WeightedParent = Parent & {weight:number};
export type BreedingSettings = {mode:'random'|'variation'|'mix'|'replay'|'edit'; parents:WeightedParent[]; variationParentId:string|null; mutation:number; replay:GanbreederParameters|null; genes:ClassGene[]|null; editing:Parent|null};
export const DEFAULT_BREEDING:BreedingSettings = {mode:'random',parents:[],variationParentId:null,mutation:1,replay:null,genes:null,editing:null};

export function editImageClasses(s:BreedingSettings,parent:Parent):BreedingSettings {
  return {...s,mode:'edit',editing:structuredClone(parent),genes:parent.parameters.class_weights.map(c=>({...c,weight:c.weight*100}))};
}
export function classProportions(genes:ClassGene[]) {
  const total=genes.reduce((sum,c)=>sum+c.weight,0);
  return genes.map(c=>total>0?c.weight/total:0);
}
export function classGenesReady(genes:ClassGene[]) {
  return genes.length>0&&genes.length<=MAX_CLASSES&&new Set(genes.map(c=>c.class_id)).size===genes.length&&
    genes.every(c=>Number.isInteger(c.class_id)&&c.class_id>=0&&c.class_id<1000&&Number.isFinite(c.weight)&&c.weight>=0&&c.weight<=100)&&genes.some(c=>c.weight>0);
}

export function addParent(s:BreedingSettings,parent:Parent):BreedingSettings {
  if(s.parents.length>=MAX_PARENTS||s.parents.some(p=>p.runId===parent.runId))return s;
  const parents=[...s.parents,{...parent,weight:100}];
  return {...s,parents,genes:null,variationParentId:s.variationParentId??parent.runId,mode:parents.length>1?'mix':'variation'};
}
export function removeParent(s:BreedingSettings,runId:string):BreedingSettings {
  const parents=s.parents.filter(p=>p.runId!==runId);
  const removedEditing=s.editing?.runId===runId;
  return {...s,parents,editing:removedEditing?null:s.editing,mode:removedEditing&&s.mode==='edit'?'random':s.mode,variationParentId:s.variationParentId===runId?parents[0]?.runId??null:s.variationParentId};
}
export function parentProportions(parents:WeightedParent[]) {
  const total=parents.reduce((sum,parent)=>sum+parent.weight,0);
  return parents.map(parent=>total>0?parent.weight/total:0);
}

// Isolated seeded RNG. Explicit genomes in recipes preserve replay independently of this RNG.
function randomStream(seed:number) {
  let value=seed>>>0;
  return ()=>{value=(value+0x6D2B79F5)>>>0;let t=value;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
}
function weights(values:Map<number,number>) {
  const entries=[...values].filter(([,weight])=>weight>0).sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,64);
  const total=entries.reduce((sum,[,weight])=>sum+weight,0);
  return entries.sort((a,b)=>a[0]-b[0]).map(([class_id,weight])=>({class_id,weight:weight/total}));
}
export function breedingReady(s:BreedingSettings) {
  if(s.mode!=='replay'&&s.genes!==null&&!classGenesReady(s.genes))return false;
  if(!Number.isFinite(s.mutation)||s.mutation<0||s.mutation>1||s.parents.length>MAX_PARENTS||
    new Set(s.parents.map(p=>p.runId)).size!==s.parents.length||s.parents.some(p=>!Number.isFinite(p.weight)||p.weight<0||p.weight>100))return false;
  return s.mode==='random'||s.mode==='edit'&&!!s.editing||s.mode==='replay'&&!!s.replay||s.mode==='variation'&&s.parents.some(p=>p.runId===s.variationParentId)||
    s.mode==='mix'&&s.parents.length>=2&&s.parents.some(p=>p.weight>0);
}
export function breed(seed:number,s:BreedingSettings):GanbreederParameters {
  if(!Number.isInteger(seed)||seed<0||seed>4294967295||!breedingReady(s))throw new Error('Check the selected parents and image class weights.');
  if(s.mode==='replay'&&s.replay)return structuredClone(s.replay);
  const random=randomStream(seed),classes=new Map<number,number>();
  let latent:number[];
  let parents:string[]=[],parentWeights:number[]=[];
  if(s.mode==='random') {
    latent=Array.from({length:140},()=>{
      let z:number;
      do {z=Math.sqrt(-2*Math.log(Math.max(random(),Number.EPSILON)))*Math.cos(2*Math.PI*random());} while(Math.abs(z)>2);
      return z*.5;
    });
    const count=1+Math.floor(random()*3);
    for(let i=0;i<count;i++)classes.set(Math.floor(random()*1000),Math.max(random(),Number.EPSILON));
  } else if(s.mode==='edit') {
    const base=s.editing!;latent=[...base.parameters.latent];parents=[base.runId];parentWeights=[1];
    for(const c of base.parameters.class_weights)classes.set(c.class_id,c.weight);
  } else if(s.mode==='mix') {
    parentWeights=parentProportions(s.parents);parents=s.parents.map(p=>p.runId);
    latent=Array(140).fill(0);
    s.parents.forEach((parent,index)=>{
      const proportion=parentWeights[index];
      parent.parameters.latent.forEach((x,i)=>{latent[i]+=x*proportion;});
      for(const c of parent.parameters.class_weights)classes.set(c.class_id,(classes.get(c.class_id)??0)+c.weight*proportion);
    });
  } else {
    const a=s.parents.find(p=>p.runId===s.variationParentId)!;parents=[a.runId];parentWeights=[1];
    for(const c of a.parameters.class_weights)classes.set(c.class_id,c.weight);
    if(s.mutation===0) {
      latent=[...a.parameters.latent];
    } else {
      const mean=a.parameters.latent.reduce((sum,x)=>sum+x,0)/140;
      const deviation=Math.sqrt(a.parameters.latent.reduce((sum,x)=>sum+(x-mean)**2,0)/140);
      latent=a.parameters.latent.map(x=>x+(random()-.5)*deviation*4*s.mutation);
      const maximum=Math.max(...latent.map(Math.abs));
      if(maximum>0)latent=latent.map(x=>x/maximum);
      if(random()<.2*s.mutation&&classes.size>1){const id=[...classes.keys()][Math.floor(random()*classes.size)];classes.set(id,classes.get(id)!*(.2+random()*.6));}
      if(random()<.3*s.mutation){const id=Math.floor(random()*1000);classes.set(id,(classes.get(id)??0)+random()*.5);}
      // The historical variation step removes class weights below two percent.
      for(const [id,weight] of classes)if(weight<.02&&classes.size>1)classes.delete(id);
    }
  }
  // Class controls replace only the conditioning vector. Seeded shape/parent mixing is unchanged.
  const selected=s.genes===null?classes:new Map(s.genes.map(c=>[c.class_id,c.weight]));
  return {model_id:'ganbreeder',width:256,height:256,image_count:1,truncation:.5,latent:latent as GanbreederParameters['latent'],class_weights:weights(selected) as GanbreederParameters['class_weights'],operation:s.mode==='edit'?'variation':s.mode as 'random'|'variation'|'mix',parent_ids:parents,parent_weights:parentWeights};
}
