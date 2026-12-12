'use client';

import {useEffect,useState} from 'react';
import {mediaRequest} from '../../web/features/audio/media-client';
import {audioModels} from '../../web/features/audio/catalog';
import {videoModels} from '../../web/features/video/catalog';
import {appPath} from '../../web/lib/app-path';
import styles from './library.module.css';

type FileInfo={mime:string;role:string;url:string;size:number;sha256:string};
type Item={id:string;status:string;createdAt:string;model:string;receipt?:{provider?:string;profile?:string};artifacts:FileInfo[]};
const pending=(i:Item)=>i.status==='queued'||i.status==='running';
const title=(id:string)=>[...audioModels,...videoModels].find(m=>m.id===id)?.name ?? id;

export function Library() {
  const [items,setItems]=useState<Item[]>();
  const [error,setError]=useState('');
  const [confirm,setConfirm]=useState('');
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response=await mediaRequest<{items:Item[]}>('GET',undefined,undefined,abort.signal);
        if(abort.signal.aborted)return;
        setItems(response.items);
        setError('');
        if(response.items.some(pending))timer=setTimeout(load,3000);
      } catch(e) { if(!abort.signal.aborted)setError((e as Error).message); }
    }
    void load();
    return ()=>{abort.abort();clearTimeout(timer);};
  },[revision]);

  async function remove(item:Item) {
    if(confirm!==item.id){setConfirm(item.id);return;}
    try {await mediaRequest('DELETE',item.id); setConfirm('');refresh(v=>v+1);}
    catch(e){setError((e as Error).message);}
  }
  const size=items?.reduce((n,i)=>n+i.artifacts.reduce((total,file)=>total+file.size,0),0)??0;
  return <div className={styles.library}>
    {error && <p role="alert">{error} <button onClick={()=>refresh(v=>v+1)}>Retry</button></p>}
    {!items && !error && <p role="status">Opening your library…</p>}
    {items?.length===0 && <p>Saved <a href={appPath('/audio')}>audio</a> and <a href={appPath('/video')}>video</a> will appear here.</p>}
    {!!items?.length && <p>{items.length} of 100 items · {(size/1048576).toFixed(1)} of 256 MiB</p>}
    {items?.map(item=>{
      const master=item.artifacts.find(a=>a.role==='master');
      const poster=item.artifacts.find(a=>a.role==='poster');
      const preview=item.artifacts.find(a=>a.role==='preview' && a.mime==='audio/wav');
      const verb=pending(item)?'Cancel job':'Delete';
      return <article key={item.id}>
        <div>
          <div className={styles.meta}>{new Date(item.createdAt).toLocaleString()}</div>
          <h2>{title(item.model)}</h2>
          <div>{item.status==='completed'?item.receipt?.profile ?? item.receipt?.provider:item.status}</div>
          {master?.mime==='video/mp4' && <video controls preload="metadata" poster={poster?.url} src={master.url}/>}
          {master?.mime==='audio/wav' && <audio controls preload="metadata" src={master.url}/>}
          {preview && <audio controls preload="metadata" aria-label="Synthesized melody preview" src={preview.url}/>}
          <div className={styles.actions}>{item.artifacts.map(file=>
            <a key={file.role} href={file.url} download={item.model+'-'+file.role+'.'+file.mime.split('/')[1]}>
              Download {file.role} · {file.mime.split('/')[1].toUpperCase()}</a>)}</div>
          {item.receipt && <details><summary>Generation record</summary>
            <pre>{JSON.stringify({...item.receipt,files:item.artifacts.map(({role,size,sha256})=>({role,size,sha256}))},null,2)}</pre>
          </details>}
        </div>
        <div className={styles.actions}>
          <button onClick={()=>void remove(item)}>{confirm===item.id?'Confirm '+verb.toLowerCase():verb}</button>
          {confirm===item.id && <button onClick={()=>setConfirm('')}>Keep</button>}
        </div>
      </article>;
    })}
  </div>;
}
