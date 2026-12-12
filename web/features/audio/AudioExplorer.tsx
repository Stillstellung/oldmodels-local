'use client';
import { useState } from 'react';
import { AudioSandbox } from './AudioSandbox';
import { NeuralAudioSandbox } from './NeuralAudioSandbox';
import {neuralAudioModels,type NeuralAudioModel} from './inference';
import styles from './audio.module.css';

const choices=[{id:'musicvae',name:'MusicVAE',year:'2018'},{id:'vits',name:'VITS',year:'2021'},{id:'riffusion',name:'Riffusion v1',year:'2022'},{id:'audioldm',name:'AudioLDM',year:'2023'},{id:'musicgen',name:'MusicGen Small',year:'2023'}] as const;
export function AudioExplorer({initialModel}:{initialModel:string}) {
  const [selected,setSelected]=useState(initialModel);
  function select(id:string) {
    setSelected(id);
    const url=new URL(location.href);url.searchParams.set('model',id);history.replaceState(null,'',url);
  }
  return <>
    <nav className={styles.modelRail} aria-label="Available audio models">{choices.map(model=><div key={model.id}>
      <div className={styles.year}>{model.year}</div>
      <button className={styles.node} aria-pressed={selected===model.id} onClick={()=>select(model.id)}>{model.name}</button>
    </div>)}</nav>
    {neuralAudioModels.includes(selected as NeuralAudioModel)?<NeuralAudioSandbox key={selected} model={selected as NeuralAudioModel}/>:<AudioSandbox/>}
  </>;
}
