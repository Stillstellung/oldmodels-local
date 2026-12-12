import { dispatch } from '../../../../../services/http/runtime.mjs';
export const runtime = 'nodejs';
export const maxDuration = 60;
export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  return dispatch(request, 'cancel', (await context.params).runId);
}
