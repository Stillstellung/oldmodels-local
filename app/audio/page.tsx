import {notFound} from 'next/navigation';
import {MediaTabs} from '../../web/features/audio/MediaTabs';
import { AudioExplorer } from '../../web/features/audio/AudioExplorer';
import {neuralAudioModels,type NeuralAudioModel} from '../../web/features/audio/inference';
import styles from '../../web/features/audio/audio.module.css';
export const metadata = {title:'Audio sandbox — Old Models',description:'Historical music, speech and sound generation.'};
export const dynamic = 'force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<{model?:string}>}) {
  const {model}=await searchParams;
  if (process.env.OLD_MODELS_MEDIA_ENABLED !== '1') notFound();
  return <main id="main" className={styles.page}>
    <MediaTabs current="Audio" />
    <AudioExplorer initialModel={model&&neuralAudioModels.includes(model as NeuralAudioModel)?model:'musicvae'} />
  </main>;
}
