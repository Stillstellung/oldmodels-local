'use client';
import { useEffect,useState } from 'react';

export function MediaReceipt({receipt}:{receipt:{model:string;parameters:{seed:number}}}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{
    const href=URL.createObjectURL(new Blob([JSON.stringify(receipt,null,2)],{type:'application/json'}));
    setUrl(href);
    return ()=>URL.revokeObjectURL(href);
  },[receipt]);
  const {profile,device}=receipt as {profile?:string;device?:string};
  return <>
    {typeof profile==='string'&&<span>{profile}{typeof device==='string'?' · '+device:''}</span>}
    {url&&<a href={url} download={`${receipt.model}-${receipt.parameters.seed}.json`}>Download recipe</a>}
  </>;
}
