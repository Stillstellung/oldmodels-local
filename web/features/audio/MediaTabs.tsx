import {appPath} from '../../lib/app-path';
import styles from './audio.module.css';

export function MediaTabs({current}:{current:'Image'|'Audio'|'Video'}) {
  return <nav className={styles.tabs} aria-label="Archive medium">
    {(['Image','Audio','Video'] as const).map(name=>
      <a key={name} href={appPath(name==='Image'?'/':'/'+name.toLowerCase())}
        aria-current={name===current?'page':undefined}>{name}</a>)}
    <a href={appPath('/media')}>My media</a>
    <a className={styles.archiveLink} href={appPath('/archive/'+current.toLowerCase())}>{current} timeline ↗</a>
  </nav>;
}
