import { accountDatabase } from '../../../lib/account-database';
import { publicPerformanceSummary } from '../../../services/performance/timings.mjs';
export const runtime = 'nodejs';
export const maxDuration = 10;
export async function GET() {
  if (!process.env.OLD_MODELS_DATABASE_URL) return Response.json({items: []}, {headers: {'Cache-Control': 'no-store'}});
  try {
    return Response.json({items: await publicPerformanceSummary(accountDatabase())}, {headers: {'Cache-Control': 'public, max-age=60, s-maxage=60'}});
  } catch {
    return Response.json({items: []}, {headers: {'Cache-Control': 'no-store'}});
  }
}
