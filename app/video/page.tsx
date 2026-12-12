import {notFound} from 'next/navigation';
import {MediaTabs} from '../../web/features/audio/MediaTabs';
import {VideoSandbox} from '../../web/features/video/VideoSandbox';
import styles from '../../web/features/audio/audio.module.css';
export const metadata={title:'Video sandbox — Old Models',description:'Explore historical video generation models.'};
export const dynamic='force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<{model?:string}>}){
  const {model}=await searchParams;
  if (process.env.OLD_MODELS_MEDIA_ENABLED !== '1') notFound();
  return <main id="main" className={styles.page}>
    <MediaTabs current="Video" />
    <VideoSandbox initialModel={model==='modelscope'||model==='cogvideo'?model:'text2video-zero'}/>
  </main>;
}
