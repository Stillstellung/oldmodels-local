import { MediaNotice, ModelAccess, TimelineNav } from '../ArchiveLinks';
import { audioModels } from '../../../web/features/audio/catalog';
import styles from '../image/essay.module.css';
export const dynamic = 'force-dynamic';
export const metadata = {title:'Audio generation timeline — Old Models',description:'Audio and symbolic music models from 2016 to 2023, with sources and checkpoint status.'};
export default function Page() {
  return <main id="main" className={styles.essay}>
    <TimelineNav current="audio" />
    <section className={styles.intro}>
      <h1>Audio Generation Models <span>2016—2023</span></h1>
      <MediaNotice medium="audio" />
    </section>
    <nav className={styles.index} aria-label="Audio models">{audioModels.map((m,i)=><a key={m.id} href={`#${m.id}`}><span>{String(i+1).padStart(2,'0')}</span>{m.name}</a>)}</nav>
    <div className={styles.timeline}>{audioModels.map(m=><article key={m.id} id={m.id} className={styles.chapter} aria-labelledby={`${m.id}-title`}>
      <div className={styles.date}><span className={styles.dot} /><span>{m.date.slice(0,4)}</span><small>{['January','February','March','April','May','June','July','August','September','October','November','December'][Number(m.date.slice(5))-1]}</small></div>
      <div className={styles.chapterBody}>
        <div className={styles.chapterHeading}><h2 id={`${m.id}-title`}>{m.name}</h2><p className={styles.availability}><ModelAccess medium="audio" model={m} /> · {m.kind}</p></div>
        <div className={styles.prose}><p>{m.body}</p><p><a className={styles.source} href={m.source} target="_blank" rel="noreferrer">Original publication ↗</a></p>
          <details><summary>Checkpoint status</summary><p>{m.checkpointNote}</p>{m.checkpointSource&&<a href={m.checkpointSource} target="_blank" rel="noreferrer">Publisher or recovery source ↗</a>}</details>
        </div>
      </div>
    </article>)}</div>
    <footer className={styles.footer}><p>Dates refer to research or public release milestones. Later conversions and independent implementations are identified separately. A located checkpoint is not necessarily recovered or runnable.</p></footer>
  </main>;
}
