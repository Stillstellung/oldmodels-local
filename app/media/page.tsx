import {notFound} from 'next/navigation';
import {appPath} from '../../web/lib/app-path';
import {Library} from './Library';
import styles from '../../web/features/audio/audio.module.css';
export const dynamic='force-dynamic';
export const metadata={title:'My media — Old Models',robots:{index:false,follow:false}};
export default function Page() {
  if(process.env.OLD_MODELS_MEDIA_ENABLED!=='1') notFound();
  return <main className={styles.page} id="main">
    <nav className={styles.tabs} aria-label="Archive medium">
      <a href={appPath('/')}>Image</a><a href={appPath('/audio')}>Audio</a>
      <a href={appPath('/video')}>Video</a><a href={appPath('/media')} aria-current="page">My media</a>
    </nav>
    <h1>My media</h1>
    <Library/>
  </main>;
}
