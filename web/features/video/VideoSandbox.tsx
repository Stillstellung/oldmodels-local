'use client';
import {useRef,useState} from 'react';
import presets from '../../../services/workers/media-presets.json';
import {videoRequest,type VideoOutput,type VideoModel} from './inference';
import {artifact} from '../audio/media-client';
import {useMediaJob} from '../audio/useMediaJob';
import {MediaReceipt} from '../audio/MediaReceipt';
import styles from '../audio/audio.module.css';

export function VideoSandbox({initialModel='text2video-zero'}:{initialModel?:VideoModel}) {
  const [model,setModel]=useState<VideoModel>(initialModel),[steps,setSteps]=useState(20);
  const modelscope=model==='modelscope',cogvideo=model==='cogvideo';
  const title=cogvideo?'CogVideo':modelscope?'ModelScope':'Text2Video-Zero';
  const [text,setText]=useState(initialModel==='cogvideo'?'一只熊猫在草地上行走':'A horse galloping through a meadow'),[seed,setSeed]=useState('42');
  const [requestedGuidance,setGuidance]=useState(7.5),[motionX,setMotionX]=useState(12),[motionY,setMotionY]=useState(12);
  // The pinned Text2Video-Zero pipeline requires classifier-free guidance.
  const minGuidance=presets.models[modelscope?'modelscope':'text2video-zero'].fields.guidance.min;
  const guidance=Math.max(minGuidance,requestedGuidance);
  const {item,busy,elapsed,message,setMessage,canCancel,removing,remove,submit,enabled,reason}=useMediaJob<VideoOutput['receipt']>(model,'video');
  const result=item?.receipt?.model===model?{
    receipt:item.receipt,video:artifact(item,'master','video/mp4'),poster:artifact(item,'poster','image/png'),
  }:null;
  const player=useRef<HTMLVideoElement>(null);
  async function generate(event:React.FormEvent){
    event.preventDefault();
    let parameters;
    try {parameters=videoRequest({model,text,seed:seed.trim()===''?crypto.getRandomValues(new Uint32Array(1))[0]:Number(seed),...(cogvideo?{}:{guidance,...(modelscope?{steps}:{motion_x:motionX,motion_y:motionY})})});setSeed(String(parameters.seed));}
    catch(error){setMessage(error instanceof Error?error.message:'Check your settings.');return;}
    player.current?.pause();
    await submit(parameters);
  }
  return <>
    <nav className={styles.modelRail} aria-label="Available video models">{(['cogvideo','modelscope','text2video-zero'] as const).map(id=><div key={id}><div className={styles.year}>{id==='cogvideo'?'2022':'2023'}</div><button className={styles.node} aria-pressed={model===id} disabled={busy} onClick={()=>{setModel(id);const url=new URL(location.href);url.searchParams.set('model',id);history.replaceState(null,'',url);setText(id==='cogvideo'?'一只熊猫在草地上行走':'A horse galloping through a meadow');setMessage('');player.current?.pause();}}>{id==='cogvideo'?'CogVideo':id==='modelscope'?'ModelScope':'Text2Video-Zero'}</button></div>)}</nav>
    <section className={styles.sandbox} aria-label="Video sandbox">
      <form className={styles.controls} onSubmit={generate}>
        <h1>{title}</h1>
        <p>{cogvideo?'Original 2022 CogVideo with Chinese text conditioning and its original frame interpolation and learned super-resolution stages.':modelscope?'The original 2023 ModelScope text-to-video checkpoint, served with Diffusers. Generates sixteen frames from a prompt.':'A 2023 method for generating short videos with an image model. This version uses Stable Diffusion 1.5 and the Diffusers implementation.'}</p>
        <p><a href={cogvideo?'https://github.com/zai-org/CogVideo/tree/CogVideo':modelscope?'https://huggingface.co/ali-vilab/text-to-video-ms-1.7b':'https://github.com/Picsart-AI-Research/Text2Video-Zero'} target="_blank" rel="noreferrer">Original project ↗</a></p>
        <fieldset disabled={busy}>
          <label className={styles.field}>{cogvideo?'Your prompt (Chinese)':'Your prompt'}<textarea rows={4} maxLength={cogvideo?100:300} value={text} onChange={e=>setText(e.target.value)}/></label>
          <label className={styles.field}>Seed (leave blank for random)<input inputMode="numeric" value={seed} onChange={e=>setSeed(e.target.value)}/></label>
          {!cogvideo&&<label className={styles.field} htmlFor="video-guidance"><span>Prompt guidance <output>{guidance}</output></span><input id="video-guidance" aria-label="Prompt guidance" type="range" min={minGuidance} max="15" step=".5" value={guidance} onChange={e=>setGuidance(Number(e.target.value))}/></label>}
          {!modelscope&&!cogvideo&&<>
          <label className={styles.field} htmlFor="video-motion-x"><span>Horizontal motion <output>{motionX}</output></span><input id="video-motion-x" aria-label="Horizontal motion" type="range" min="-20" max="20" value={motionX} onChange={e=>setMotionX(Number(e.target.value))}/></label>
          <label className={styles.field} htmlFor="video-motion-y"><span>Vertical motion <output>{motionY}</output></span><input id="video-motion-y" aria-label="Vertical motion" type="range" min="-20" max="20" value={motionY} onChange={e=>setMotionY(Number(e.target.value))}/></label>
          <p>Motion shifts the latent image between frames. It does not specify an object’s path.</p>
          </>}
          {modelscope&&<label className={styles.field}>Steps<select value={steps} onChange={e=>setSteps(Number(e.target.value))}>{[10,20,30,50].map(n=><option key={n} value={n}>{n}</option>)}</select></label>}
        </fieldset>
        <p>{cogvideo?'480 × 480 · 33 frames · 8 fps · 4.125 seconds':modelscope?'256 × 256 · 16 frames · 8 fps · 2 seconds':'512 × 512 · 8 frames · 4 fps · 2 seconds'} · silent</p>
        {cogvideo&&<p>Requires a high-memory GPU. Generation continues in the background while this page checks its status.</p>}
        <button className={styles.generate} disabled={busy||removing||!enabled}>{busy?'Generating video…':'Generate video'}</button>
        {!enabled&&<p>{reason}</p>}
        {busy&&<div className={styles.actions}><span className={styles.pending} aria-hidden="true"/><span>{elapsed}s elapsed</span><button type="button" disabled={!canCancel} onClick={remove}>Cancel</button></div>}
        <p role="status" aria-live="polite">{message}</p>
      </form>
      <div className={styles.result}>
        {result?<>
          <video ref={player} className={styles.video} src={result.video} poster={result.poster} controls playsInline preload="metadata" aria-label="Generated video"/>
          <div className={styles.actions}>
            <a href={result.video} download={`${result.receipt.model}-${result.receipt.parameters.seed}.mp4`}>Download MP4</a>
            <MediaReceipt receipt={result.receipt}/>
            <button type="button" disabled={busy||removing} aria-label="Delete video generation" onClick={()=>{player.current?.pause();void remove();}}>Delete from library</button>
          </div>
        </>:<div className={styles.empty}><p>Your video will appear here.<br/>Press play to watch.</p></div>}
      </div>
    </section>
    <p className={styles.notice}>Completed videos save to your private media library. If you leave this page, check the library before submitting again.</p>
  </>;
}
