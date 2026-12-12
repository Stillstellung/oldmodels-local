import { localSingleUser } from '../lib/accounts-config';
import { MediaTabs } from '../web/features/audio/MediaTabs';
import type { Metadata } from 'next';
import Link from 'next/link';
import { GenerationAccessProvider } from '../web/features/accounts/GenerationAccess';
import { timelineModels } from '../web/features/timeline/models';
import { TimelineSandbox } from '../web/features/timeline/TimelineSandbox';
import styles from '../web/features/timeline/timeline.module.css';
import { WelcomeMessage } from '../web/features/accounts/WelcomeMessage';

// Index only the public entry page in production. Account, admin, development,
// and all preview pages keep the root layout's noindex policy.
const indexPublicSandbox = process.env.VERCEL_ENV === 'production';

export const metadata: Metadata = {
  title: 'Old Models Foundation — Playable AI Model Archive',
  description: 'Explore and run historic AI image-generation models in the Old Models Foundation playable archive.',
  alternates: { canonical: 'https://www.oldmodels.org/sandbox' },
  robots: { index: indexPublicSandbox, follow: indexPublicSandbox },
};

function configuredFeedbackEmail() {
  const value = process.env.OLD_MODELS_FEEDBACK_EMAIL?.trim();
  return value && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(value)
    ? value
    : null;
}

export default async function Home({ searchParams }: { searchParams?: Promise<{ welcome?: string; model?: string | string[] }> }) {
  const feedbackEmail = configuredFeedbackEmail();
  const params = await searchParams;
  const welcome = params?.welcome === '1';
  const initialModelId = timelineModels.find(model => model.id === params?.model)?.id ?? (localSingleUser ? 'original-vae' : 'deepdream');
  return <main id="main" className={styles.page}>
    <h1 className={styles.srOnly}>Old Models Foundation</h1>
    {process.env.OLD_MODELS_MEDIA_ENABLED === "1" && <MediaTabs current="Image" />}
    <WelcomeMessage requested={welcome} />
    <GenerationAccessProvider required={!localSingleUser && process.env.OLD_MODELS_REQUIRE_ACCOUNT_FOR_GENERATION === '1'}><TimelineSandbox key={initialModelId} initialModelId={initialModelId} /></GenerationAccessProvider>
    {localSingleUser ? <details className="betaGuidance">
      <summary>Local storage and privacy</summary>
      <p>Everyone with access to this installation shares one local library. Keep it private and back up your data. Open the <Link href="/account">local library</Link> to manage saved images.</p>
    </details> : <details className="betaGuidance">
      <summary>Beta · allowance, privacy &amp; help</summary>
      <p>Browser generation is free to use without an account. Hosted runs have an allowance of up to <strong>25 generations per account per day</strong>, resetting at <strong>00:00 UTC</strong>, subject to shared capacity and compute limits. If the queue is full, wait before trying again.</p>
      <p>Download your hosted PNG and recipe. Hosted image downloads and uploaded sources expire after <strong>24 hours</strong>. Run access expires after 7 days; minimal accounting records can remain. Successful signed-in generations save automatically within the gallery allowance shown in your <Link href="/account">Account</Link>. Saved images remain until removed or your account is deleted.</p>
      <p>If a submission is interrupted, use the available <strong>Check same submission</strong> or <strong>Refresh run status</strong> action. A recipe does not preserve an expired uploaded source; you will need to upload it again.</p>
      <p>Use images you have permission to upload. Do not upload sensitive personal material or request abusive or explicit content. Historical models can produce biased or unexpected results. Outputs are private to your session in the sandbox; page-view analytics exclude prompts, images and run IDs.</p>
      <p>For troubleshooting, note the model, visible error and browser/device. Do not share session tokens or private images in a report.{feedbackEmail ? <> You can <a href={`mailto:${feedbackEmail}`}>email feedback</a> with those details.</> : null}</p>
    </details>}
  </main>;
}
