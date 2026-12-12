import type { Metadata } from 'next';
import { selfHosted } from '../../services/providers/self-hosted.mjs';
import { appPath } from '../../web/lib/app-path';
import { Setup } from './Setup';
import styles from './local.module.css';

export const dynamic = 'force-dynamic';

const title = 'Old Models Local';
const description = 'Run historical image, audio and video models offline. Check hardware requirements, choose a model set and set up Old Models Local.';
const canonical = 'https://www.oldmodels.org/local';
const indexGuide = process.env.VERCEL_ENV === 'production';
export const metadata: Metadata = {
  title, description,
  alternates: { canonical },
  openGraph: { title, description, url: canonical, siteName: 'Old Models' },
  robots: { index: indexGuide, follow: indexGuide },
};

const groups = [
  {
    id: 'image', name: 'Image',
    models: [
      ['efros-leung', 'Efros–Leung'], ['image-quilting', 'Image Quilting'],
      ['original-vae', 'Original VAE'], ['draw', 'DRAW'],
    ],
    note: 'Synthesize textures or generate handwritten digits. These four run directly in the browser.',
  },
  {
    id: 'audio', name: 'Audio',
    models: [
      ['musicvae', 'MusicVAE'], ['vits', 'VITS'], ['riffusion', 'Riffusion'],
      ['audioldm', 'AudioLDM'], ['musicgen', 'MusicGen Small'],
    ],
    note: 'Compose a melody, synthesize speech or generate music and sound effects. The smaller Mac setup includes MusicVAE and VITS.',
  },
  {
    id: 'video', name: 'Video',
    models: [['modelscope', 'ModelScope'], ['text2video-zero', 'Text2Video-Zero']],
    note: 'Each model makes a two-second silent clip. On a 64 GiB Mac, ModelScope took about two minutes and Text2Video-Zero about six. Other settings and hardware can change those times.',
  },
] as const;

export default function LocalPage() {
  const local = selfHosted();
  const media = new Set(process.env.OLD_MODELS_MEDIA_ENABLED === '1'
    ? process.env.OLD_MODELS_MEDIA_MODELS?.split(',') : []);
  return (
    <main className={styles.page} id="main">
      <div className={styles.top}>
        <div className={styles.intro}>
          <h1>Old Models Local</h1>
          <p className={styles.lead}>Run historical image, audio and video models on your own computer. Once you have the software and model files, you can work offline.</p>
          <a href="#models">Browse tested models ↓</a>
          <div className={styles.access}>
            {local ? <>
              <h2>Running locally</h2>
              <p>This installation uses your own hardware. The LOCAL badge beside the OM logo opens this guide.</p>
              <a href="https://github.com/dnlklr/oldmodels-local">View the source on GitHub ↗</a>
            </> : <>
              <h2>Get the source</h2>
              <p>Download the source from GitHub or clone it in Terminal. Then follow the <a href="#setup">installation steps</a> from the project folder.</p>
              <a href="https://github.com/dnlklr/oldmodels-local">Get Old Models Local on GitHub ↗</a>
            </>}
          </div>
          <h2>Offline use</h2>
          <p>Connect to the internet for the initial setup. After that, start the app again with the last command in the installation steps. You don’t need a hosted account.</p>
          <p>Everyone who can open the local app shares one library. Keep it on your computer and back up <code>~/.local/share/oldmodels</code> with the app stopped.</p>
        </div>
        <Setup />
      </div>

      <section className={styles.models} id="models" aria-labelledby="models-title">
        <h2 id="models-title">Tested on Apple silicon</h2>
        {groups.map(group => (
          <section key={group.id} id={group.id} className={styles.group} aria-labelledby={group.id + '-title'}>
            <h3 id={group.id + '-title'}>{group.name}</h3>
            <div>
              <ul>
                {group.models.map(([id, name]) => {
                  const image = group.id === 'image';
                  const link = image || (local && media.has(id));
                  return <li key={id}>{link
                    ? <a href={appPath(image ? '/?model=' + id + '#sandbox' : '/' + group.id + '?model=' + id)}>{name}</a>
                    : name}</li>;
                })}
              </ul>
              <p>{group.note}</p>
            </div>
            <a href={appPath('/archive/' + group.id)}>{group.name} timeline ↗</a>
          </section>
        ))}
        <p className={styles.note}>Original CogVideo requires a separate NVIDIA A100 setup and verified model files. It still needs hardware testing. See <code>docs/old-models-local.md</code> in the source folder for the Docker guide and model file requirements.</p>
        <a href="#setup">Back to installation ↑</a>
      </section>
    </main>
  );
}
