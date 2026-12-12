'use client';
import { useState } from 'react';
import labels from './imagenet-labels.json';
import styles from './BigganControls.module.css';

export type BigganSettings = { classId: number; truncation: number; secondaryClassId: number | null; classMix: number; tertiaryClassId: number | null; tertiaryClassMix: number };
export const DEFAULT_BIGGAN_SETTINGS: BigganSettings = {classId:207,truncation:.4,secondaryClassId:null,classMix:.5,tertiaryClassId:null,tertiaryClassMix:.33};
const COMMON = [207,281,291,388,130,1,417,504,849,949,950];
export function bigganParameterOverrides(value:BigganSettings) {
  if (!Number.isInteger(value.classId) || value.classId < 0 || value.classId > 999 || !Number.isFinite(value.truncation) || value.truncation < .1 || value.truncation > 1) return null;
  if (value.secondaryClassId !== null && (!Number.isInteger(value.secondaryClassId) || value.secondaryClassId < 0 || value.secondaryClassId > 999 || !Number.isFinite(value.classMix) || value.classMix < 0 || value.classMix > 1)) return null;
  if(value.tertiaryClassId !== null && (value.secondaryClassId === null || !Number.isInteger(value.tertiaryClassId) || value.tertiaryClassId < 0 || value.tertiaryClassId > 999 || !Number.isFinite(value.tertiaryClassMix) || value.tertiaryClassMix < 0 || value.tertiaryClassMix > 1)) return null;
  return {class_id:value.classId,truncation:value.truncation,...(value.secondaryClassId === null ? {} : {secondary_class_id:value.secondaryClassId,class_mix:value.classMix}),...(value.tertiaryClassId === null ? {} : {tertiary_class_id:value.tertiaryClassId,tertiary_class_mix:value.tertiaryClassMix})};
}

export function BigganControls({value,onChange,disabled}:{value:BigganSettings;onChange:(value:BigganSettings)=>void;disabled:boolean}) {
  const [search,setSearch]=useState('');
  const [thirdSearch,setThirdSearch]=useState('');
  const thirdQuery=thirdSearch.trim().toLowerCase();
  const thirdVisible=labels.map((label,id)=>({label,id})).filter(item=>!thirdQuery || item.label.toLowerCase().includes(thirdQuery) || String(item.id)===thirdQuery);
  const thirdShare=value.tertiaryClassId === null ? 0 : value.tertiaryClassMix;
  const percentage=(fraction:number)=>`${Number((fraction*100).toFixed(2))}%`;
  const [secondarySearch,setSecondarySearch]=useState('');
  const secondaryQuery=secondarySearch.trim().toLowerCase();
  const secondaryVisible=labels.map((label,id)=>({label,id})).filter(item=>!secondaryQuery || item.label.toLowerCase().includes(secondaryQuery) || String(item.id)===secondaryQuery);
  const query=search.trim().toLowerCase();
  const visible=labels.map((label,id)=>({label,id})).filter(item=>!query || item.label.toLowerCase().includes(query) || String(item.id)===query);
  const selectedVisible=visible.some(item=>item.id===value.classId);
  return <fieldset className={styles.root} disabled={disabled} aria-label="BigGAN controls">
    <label htmlFor="biggan-search">Find an ImageNet class</label>
    <input id="biggan-search" type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Name or class number" />
    <label htmlFor="biggan-class">Image class</label>
    <select id="biggan-class" value={value.classId} onChange={event=>onChange({...value,classId:Number(event.target.value)})}>
      {!selectedVisible ? <option value={value.classId}>{labels[value.classId]} ({value.classId}) · selected</option> : null}
      {!query ? <optgroup label="Common choices">{COMMON.map(id=><option key={id} value={id}>{labels[id]} ({id})</option>)}</optgroup> : null}
      <optgroup label={query ? 'Matching classes' : 'All other classes'}>{visible.filter(item=>query || !COMMON.includes(item.id)).map(item=><option key={item.id} value={item.id}>{item.label} ({item.id})</option>)}</optgroup>
    </select>
    {query && !visible.length ? <p role="status">No matching classes. Your selection is unchanged.</p> : null}
    <label className={styles.toggle}><input type="checkbox" checked={value.secondaryClassId !== null} onChange={event=>onChange({...value,secondaryClassId:event.target.checked ? 281 : null,tertiaryClassId:null})} /> Mix two image classes</label>
    {value.secondaryClassId !== null ? <>
      <label htmlFor="biggan-secondary-search">Find a second class</label>
      <input id="biggan-secondary-search" type="search" value={secondarySearch} onChange={event=>setSecondarySearch(event.target.value)} placeholder="Name or class number" />
      <label htmlFor="biggan-secondary-class">Second image class</label>
      <select id="biggan-secondary-class" value={value.secondaryClassId} onChange={event=>onChange({...value,secondaryClassId:Number(event.target.value)})}>
        {!secondaryVisible.some(item=>item.id===value.secondaryClassId) ? <option value={value.secondaryClassId}>{labels[value.secondaryClassId]} ({value.secondaryClassId}) · selected</option> : null}
        {secondaryVisible.map(item=><option key={item.id} value={item.id}>{item.label} ({item.id})</option>)}
      </select>
      {secondaryQuery && !secondaryVisible.length ? <p role="status">No matching second classes. Your selection is unchanged.</p> : null}
      <label htmlFor="biggan-class-mix">Second class blend <output>{Math.round(value.classMix*100)}%</output></label>
      <input id="biggan-class-mix" type="range" min="0" max="1" step="0.01" value={value.classMix} onChange={event=>onChange({...value,classMix:Number(event.target.value)})} aria-describedby="biggan-class-mix-help" />
      <p id="biggan-class-mix-help">Sets the balance between the first two classes. The third class, when enabled, takes its share from both.</p>
      <label className={styles.toggle}><input type="checkbox" checked={value.tertiaryClassId !== null} onChange={event=>onChange({...value,tertiaryClassId:event.target.checked ? 291 : null})} /> Add a third class</label>
      {value.tertiaryClassId !== null ? <>
        <label htmlFor="biggan-third-search">Find a third class</label>
        <input id="biggan-third-search" type="search" value={thirdSearch} onChange={event=>setThirdSearch(event.target.value)} placeholder="Name or class number" />
        <label htmlFor="biggan-third-class">Third image class</label>
        <select id="biggan-third-class" value={value.tertiaryClassId} onChange={event=>onChange({...value,tertiaryClassId:Number(event.target.value)})}>
          {!thirdVisible.some(item=>item.id===value.tertiaryClassId) ? <option value={value.tertiaryClassId}>{labels[value.tertiaryClassId]} ({value.tertiaryClassId}) · selected</option> : null}
          {thirdVisible.map(item=><option key={item.id} value={item.id}>{item.label} ({item.id})</option>)}
        </select>
        {thirdQuery && !thirdVisible.length ? <p role="status">No matching third classes. Your selection is unchanged.</p> : null}
        <label htmlFor="biggan-third-mix">Third class share <output>{percentage(value.tertiaryClassMix)}</output></label>
        <input id="biggan-third-mix" type="range" min="0" max="1" step="0.01" value={value.tertiaryClassMix} onChange={event=>onChange({...value,tertiaryClassMix:Number(event.target.value)})} />
      </> : null}
      <p data-biggan-shares>First class: {percentage((1-value.classMix)*(1-thirdShare))}. Second class: {percentage(value.classMix*(1-thirdShare))}.{value.tertiaryClassId !== null ? ` Third class: ${percentage(thirdShare)}.` : ''}</p>
    </> : null}
    <label htmlFor="biggan-truncation">Truncation <output>{value.truncation.toFixed(2)}</output></label>
    <input id="biggan-truncation" type="range" min="0.1" max="1" step="0.01" value={value.truncation} onChange={event=>onChange({...value,truncation:Number(event.target.value)})} aria-describedby="biggan-truncation-help" />
    <p id="biggan-truncation-help">Lower values reduce variation.</p>
  </fieldset>;
}
