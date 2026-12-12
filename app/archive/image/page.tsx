import type { Metadata } from 'next';
import { TimelineNav } from '../ArchiveLinks';
import chapters from './chapters.json';
import selectedImages from './selected-images.json';
import { appPath } from '../../../web/lib/app-path';
import styles from './essay.module.css';
import { timelineModels } from '../../../web/features/timeline/models';

// The shared header reads the self-hosted profile when the server starts.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Image generation timeline — Old Models',
  description: 'Image generation models from 1999 to 2023, with examples and sources.',
  robots: { index: false, follow: false },
};

type Example = { url: string; alt: string; caption: string; source: string; credit: string; width?: number; height?: number };
const examples: Record<string, Example[]> = selectedImages;

const launchLabels = new Map(timelineModels.map(model => [
  model.id, model.runsInBrowser ? 'Run in your browser' : 'Available in sandbox',
]));
function sandboxHref(chapter: { id: string; availability: string }) {
  return chapter.availability === 'operational' && launchLabels.has(chapter.id)
    ? appPath(`/?model=${encodeURIComponent(chapter.id)}#sandbox`)
    : null;
}

export default function EssayPage() {
  return <main id="main" className={styles.essay}>
    <TimelineNav current="image" />
    <section className={styles.intro} aria-labelledby="essay-title">
      <h1 id="essay-title">Image Generation Models <span>1999—2023</span></h1>
    </section>
    <nav className={styles.index} aria-label="Models">{chapters.map((c,i)=><a key={c.id} href={`#${c.id}`}><span>{String(i+1).padStart(2,'0')}</span> {c.name}</a>)}</nav>
    <div className={styles.timeline}>
      {chapters.map(c=><article id={c.id} key={c.id} className={styles.chapter} aria-labelledby={`${c.id}-title`}>
        <div className={styles.date}><span className={styles.dot} /><span>{c.year}</span><small>{c.date}</small></div>
        <div className={styles.chapterBody}>
          <div className={styles.chapterHeading}>
            <h2 id={`${c.id}-title`}>{c.name}</h2>
            <p className={styles.availability}>{sandboxHref(c) ? (
              <a className={styles.sandboxLink} href={sandboxHref(c)!} aria-label={`${launchLabels.get(c.id)} · ${c.name}`}>
                {launchLabels.get(c.id)} <span aria-hidden="true">↗</span>
              </a>
            ) : c.availability === 'operational' ? 'Available in sandbox' : 'Planned'}</p>
          </div>
          {examples[c.id]?.length ? <div className={`${styles.gallery} ${examples[c.id].length === 1 ? styles.singleImage : ''}`}>
            {examples[c.id].map((example, index) => <figure key={example.url} className={styles.figure}>
              <a href={appPath(example.url)} target="_blank" rel="noreferrer" aria-label={`View image ${index + 1}: ${c.name}`}><img src={appPath(example.url)} alt={example.alt} width={example.width} height={example.height} loading="lazy" decoding="async" referrerPolicy="no-referrer" /></a>
              <figcaption><span>{example.caption}</span><a href={example.source} target="_blank" rel="noreferrer">{example.credit} <span aria-hidden="true">↗</span></a></figcaption>
            </figure>)}
          </div> : null}
          <div className={styles.prose}><p>{c.body}</p><a className={styles.source} href={c.source} target="_blank" rel="noreferrer">Source ↗</a></div>
        </div>
      </article>)}
    </div>
    <footer className={styles.footer}><details><summary>Image credits</summary><p>Images are hosted by their publishers. Dates refer to project milestones; later examples are labeled in the captions.</p><p>Google’s visualization is licensed under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Other image permissions are pending review.</p><ol>{chapters.flatMap(c => (examples[c.id] ?? []).map((example, index) => <li key={`${c.id}-${index}`}><a href={example.source}>{c.name} · {index + 1}</a> — {example.credit}.</li>))}</ol></details></footer>
  </main>;
}
