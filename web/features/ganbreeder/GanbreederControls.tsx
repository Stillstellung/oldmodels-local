'use client';
import labels from '../biggan/imagenet-labels.json';
import { MAX_PARENTS, parentProportions, removeParent, type BreedingSettings, type GanbreederParameters } from './genetics';
import styles from './GanbreederControls.module.css';
import {ClassGenes} from './ClassGenes';

export function GenomeLabels({parameters}:{parameters:GanbreederParameters}) {
  return <p className={styles.genes}>{[...parameters.class_weights].sort((a,b)=>b.weight-a.weight).map(c=>`${labels[c.class_id]} ${Math.round(c.weight*100)}%`).join(' · ')}</p>;
}
export function GanbreederControls({value,onChange,disabled}:{value:BreedingSettings;onChange:(value:BreedingSettings)=>void;disabled:boolean}) {
  const proportions=parentProportions(value.parents);
  return <fieldset disabled={disabled} className={styles.controls} aria-label="Ganbreeder controls">
    <div id="ganbreeder-mode" className={styles.modes} role="group" aria-label="Operation" data-mode={value.mode}>
      {([{mode:'random',label:'New'}, {mode:'variation',label:'Vary'}, {mode:'mix',label:'Mix'}] as const).map(item => <button type="button" key={item.mode} aria-pressed={value.mode===item.mode} onClick={()=>onChange({...value,mode:item.mode})}>{item.label}</button>)}
      {value.mode==='edit'&&<button type="button" aria-pressed="true">Edit classes</button>}
      {value.mode==='replay'&&<button type="button" aria-pressed="true">Repeat</button>}
    </div>
    {value.mode==='edit'&&value.editing&&<div className={styles.editing}><img src={value.editing.imageUrl} alt="Image whose classes you are editing" width="64" height="64"/><p>Change the class mix without also randomizing the image. Generate to see the result.</p></div>}
    {value.mode!=='replay'&&<ClassGenes genes={value.genes} onChange={genes=>onChange({...value,genes})} automaticLabel={value.mode==='random'?'Random mix':'Parent classes'}/>}
    {value.mode==='replay'&&value.replay&&<GenomeLabels parameters={value.replay}/>}
    {(value.mode==='variation'||value.mode==='mix')&&<>
    <p className={styles.parentHeading}>Parents · {value.parents.length} / {MAX_PARENTS}</p>
    {value.parents.length>0 && <div className={styles.parents}>{value.parents.map((parent,index)=><div key={parent.runId} className={styles.parent}>
      <strong>Parent {index+1}</strong>
      <img src={parent.imageUrl} alt={`Selected Ganbreeder parent ${index+1}`} width="96" height="96" />
      <GenomeLabels parameters={parent.parameters} />
      {value.mode==='mix'&&<>
        <label htmlFor={`ganbreeder-weight-${parent.runId}`}>Weight <output>{Math.round(proportions[index]*100)}%</output></label>
        <input id={`ganbreeder-weight-${parent.runId}`} aria-label={`Weight for parent ${index+1}`} type="range" min="0" max="100" step="1" value={parent.weight} onChange={e=>onChange({...value,parents:value.parents.map(p=>p.runId===parent.runId?{...p,weight:Number(e.target.value)}:p)})} />
      </>}
      <button type="button" aria-label={`Remove parent ${index+1}`} onClick={()=>onChange(removeParent(value,parent.runId))}>Remove</button>
    </div>)}</div>}
    {value.mode==='variation'&&<>
      <label htmlFor="ganbreeder-variation-parent">Parent to vary</label>
      <select id="ganbreeder-variation-parent" value={value.variationParentId??''} onChange={e=>onChange({...value,variationParentId:e.target.value})}>
        {!value.parents.length&&<option value="">Choose a generated image</option>}
        {value.parents.map((parent,index)=><option value={parent.runId} key={parent.runId}>Parent {index+1}</option>)}
      </select>
      <label htmlFor="ganbreeder-mutation">Variation <output>{Math.round(value.mutation*100)}%</output></label><input id="ganbreeder-mutation" type="range" min="0" max="1" step=".01" value={value.mutation} onChange={e=>onChange({...value,mutation:Number(e.target.value)})} /><p>Changes the parent’s shape and sometimes its image classes. 100% uses the original mutation strength.</p>
    </>}
    {value.mode==='mix'&&value.parents.length>=2&&<p>Weights are relative; the percentages show each parent’s share. Set a weight to 0 to leave that parent out of the mix.</p>}
    </>}
    <p role="status">{value.mode==='variation'&&!value.parents.length?'Choose “Add as parent” below a generated image to vary it.':value.mode==='mix'&&value.parents.length<2?'Choose “Add as parent” below at least two generated images to mix them.':value.mode==='mix'&&!value.parents.some(p=>p.weight>0)?'Raise at least one parent’s weight above 0.':''}</p>
  </fieldset>;
}
