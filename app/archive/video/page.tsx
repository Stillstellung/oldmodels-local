import { MediaNotice, ModelAccess, TimelineNav } from '../ArchiveLinks';
import {videoModels} from '../../../web/features/video/catalog';
import styles from '../image/essay.module.css';
export const dynamic = 'force-dynamic';
export const metadata={title:'Video generation timeline — Old Models',description:'Video models from 2016 to 2025, with source and checkpoint status.'};
export default function Page() {
  return <main id="main" className={styles.essay}>
    <TimelineNav current="video" />
    <section className={styles.intro}>
      <h1>Video Generation Models <span>2016—2025</span></h1>
      <MediaNotice medium="video" />
    </section>
  <nav className={styles.index} aria-label="Video models">{videoModels.map((m,i)=><a key={m.id} href={`#${m.id}`}><span>{String(i+1).padStart(2,'0')}</span>{m.name}</a>)}</nav>
  <div className={styles.timeline}>{videoModels.map(m=><article key={m.id} id={m.id} className={styles.chapter} aria-labelledby={`${m.id}-title`}>
    <div className={styles.date}><span className={styles.dot}/><span>{m.date.slice(0,4)}</span><small>{['January','February','March','April','May','June','July','August','September','October','November','December'][Number(m.date.slice(5))-1]}</small></div>
    <div className={styles.chapterBody}><div className={styles.chapterHeading}><h2 id={`${m.id}-title`}>{m.name}{m.date.slice(0,4)>'2023' && <small> · Later collection</small>}</h2><p className={styles.availability}><ModelAccess medium="video" model={m} /> · {m.kind}</p></div>
      <div className={styles.prose}><p>{m.body}</p><p><a className={styles.source} href={m.source} target="_blank" rel="noreferrer">Original publication ↗</a></p><details><summary>Checkpoint status</summary><p>{m.checkpointNote}</p>{m.checkpointSource&&<a href={m.checkpointSource} target="_blank" rel="noreferrer">Publisher or recovery source ↗</a>}</details></div>
    </div>
  </article>)}</div>
  <footer className={styles.footer}><p>Dates mark research or public release. Located checkpoints still need retrieval and runtime verification.</p></footer>
</main>;}
