import type { Metadata } from 'next';
import { GenerationAccessProvider } from '../../web/features/accounts/GenerationAccess';
import { LiveCompare } from '../../web/features/compare/LiveCompare';

// The shared header reads the self-hosted profile when the server starts.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Compare across eras — Old Models',
  description: 'Run the same prompt and seed across multiple historical image-generation models side by side.',
};

export default function ComparePage() {
  return (
    <main id="main">
      <GenerationAccessProvider required={process.env.OLD_MODELS_REQUIRE_ACCOUNT_FOR_GENERATION === '1'}>
        <LiveCompare />
      </GenerationAccessProvider>
    </main>
  );
}
