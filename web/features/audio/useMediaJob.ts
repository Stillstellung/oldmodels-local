'use client';
import {useEffect, useRef, useState} from 'react';
import {artifact,mediaRequest,type MediaItem} from './media-client';

export function useMediaModels() {
  const [models,setModels]=useState<string[]>([]);
  const [reason,setReason]=useState('Checking available models…');
  useEffect(()=>{
    const controller=new AbortController();
    mediaRequest<{models:string[]}>('GET',undefined,undefined,controller.signal)
      .then(({models})=>{
        if(!Array.isArray(models))throw Error('Could not check installed models.');
        setModels(models);
        setReason('This model has no configured worker on this installation.');
      })
      .catch(e=>{if(!controller.signal.aborted)setReason(e instanceof Error?e.message:'Could not check installed models.');});
    return ()=>controller.abort();
  },[]);
  return {models,reason};
}

// Navigation only detaches the poll. Explicit cancellation must reach the queue.
export function useMediaJob<T extends {model:string;parameters:{seed:number}}>(model:string,kind:'audio'|'video') {
  const [item,setItem]=useState<MediaItem<T>|null>(null);
  const [busy,setBusy]=useState(false), [message,setMessage]=useState(''), [elapsed,setElapsed]=useState(0);
  const [availableId,setAvailableId]=useState<string|null>(null);
  const [removing,setRemoving]=useState(false);
  const current=useRef<AbortController|null>(null);
  const {models,reason}=useMediaModels();
  useEffect(()=>{
    setMessage('');setItem(null);setBusy(false);setAvailableId(null);
    return ()=>{current.current?.abort();current.current=null;};
  },[model]);
  useEffect(()=>{
    if (!busy) return;
    const start=Date.now();
    const timer=setInterval(()=>setElapsed(Math.floor((Date.now()-start)/1000)),1000);
    return ()=>clearInterval(timer);
  },[busy]);
  async function submit(parameters:unknown) {
    if(current.current||removing||!models.includes(model))return;
    const controller=new AbortController(), signal=controller.signal;
    current.current=controller;
    setBusy(true);setElapsed(0);setMessage('Submitting…');
    try {
      const first=await mediaRequest<MediaItem<T>>('POST',undefined,parameters,signal);
      const id=first.id;
      if(!id)throw Error('Could not confirm submission. Check your media library.');
      if(signal.aborted)return;
      setAvailableId(id);
      let job=first;
      while(!signal.aborted) {
        if(job.status==='completed' && job.receipt && job.artifacts) {
          if(job.receipt.model!==model)throw Error('The result did not match the selected model.');
          artifact(job,'master',kind==='audio'?'audio/wav':'video/mp4');
          if(kind==='video')artifact(job,'poster','image/png');
          if(model==='riffusion')artifact(job,'spectrogram','image/png');
          setItem(job);setMessage('Saved to your private media library.');return;
        }
        if(job.status==='failed')throw Error('Generation failed. Check your media library.');
        if(job.status==='cancelled'){setMessage('Generation cancelled.');return;}
        setMessage(job.status==='queued'?'Waiting in queue…':'Generating…');
        await new Promise(resolve=>setTimeout(resolve,model==='cogvideo'?5000:1500));
        if(signal.aborted)return;
        job=await mediaRequest<MediaItem<T>>('GET',id,undefined,signal);
      }
    } catch(e) {
      if(!signal.aborted)setMessage(e instanceof Error?e.message:'Check your media library for this submission.');
    } finally {
      if(current.current===controller){current.current=null;setBusy(false);setAvailableId(null);}
    }
  }
  async function remove() {
    const active=busy && availableId;
    const id=active || item?.id;
    if(!id || removing || (busy&&!active))return;
    setRemoving(true);
    if(active)current.current?.abort();
    try {
      await mediaRequest('DELETE',id);
      if(!active)setItem(null);
      setMessage(active?'Cancellation requested. Check the library for the final status.':'Removed from your media library.');
    } catch(e) {
      setMessage(e instanceof Error?e.message:'Check your media library.');
    } finally { setRemoving(false); }
  }
  return {item,busy,message,setMessage,elapsed,canCancel:!!availableId&&!removing,
    removing,remove,submit,enabled:models.includes(model),reason};
}
