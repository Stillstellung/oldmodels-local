'use client';
import { type Melody } from './music';
import styles from './audio.module.css';
export function BlendPad({corners,x,y,onPosition,onSet,onLoad,onGenerate,onBlend,disabled,hasCurrent}:{corners:(Melody|null)[];x:number;y:number;onPosition:(x:number,y:number)=>void;onSet:(index:number)=>void;onLoad:(index:number)=>void;onGenerate:()=>void;onBlend:()=>void;disabled:boolean;hasCurrent:boolean}) {
  const ready=corners.every(Boolean);
  function position(e:React.PointerEvent<HTMLDivElement>){if(disabled)return;const r=e.currentTarget.getBoundingClientRect();onPosition(Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)),Math.min(1,Math.max(0,(e.clientY-r.top)/r.height)));}
  return <section className={styles.blendSection} aria-label="Four-corner melody blend">
    <h2>Four-corner blend</h2>
    <p>Store a melody in each corner or generate four. Choose a position, then blend their learned representations. Even an exact corner is reconstructed by the model.</p>
    <div className={styles.cornerActions}>{corners.map((c,i)=><div key={i}><strong>{['A · top left','B · top right','C · bottom left','D · bottom right'][i]}</strong><span>{c?`${c.notes.length} notes`:'Empty'}</span><button type="button" disabled={disabled||!hasCurrent} onClick={()=>onSet(i)}>Store current</button><button type="button" disabled={disabled||!c} onClick={()=>onLoad(i)}>Load</button></div>)}</div>
    <div className={styles.blendPad} role="group" aria-label="Blend position; use horizontal and vertical controls below"
      onPointerDown={e=>{if(disabled)return;e.currentTarget.setPointerCapture(e.pointerId);position(e);}}
      onPointerMove={e=>{if(e.buttons)position(e);}}>
      <span className={styles.cornerA}>A</span><span className={styles.cornerB}>B</span><span className={styles.cornerC}>C</span><span className={styles.cornerD}>D</span>
      <span className={styles.blendDot} style={{left:`${x*100}%`,top:`${y*100}%`}}/>
    </div>
    <label className={styles.field} htmlFor="blend-x">Horizontal — left to right: {Math.round(x*100)}%<input id="blend-x" type="range" min="0" max="1" step=".01" value={x} disabled={disabled} onChange={e=>onPosition(Number(e.target.value),y)}/></label>
    <label className={styles.field} htmlFor="blend-y">Vertical — top to bottom: {Math.round(y*100)}%<input id="blend-y" type="range" min="0" max="1" step=".01" value={y} disabled={disabled} onChange={e=>onPosition(x,Number(e.target.value))}/></label>
    <div className={styles.actions}><button type="button" disabled={disabled} onClick={onGenerate}>Generate four corners</button><button type="button" disabled={disabled||!ready} onClick={onBlend}>Blend melodies</button></div>
  </section>;
}
