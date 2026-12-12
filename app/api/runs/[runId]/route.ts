import { dispatch } from '../../../../services/http/runtime.mjs';
export const runtime = 'nodejs';
export const maxDuration = 60;
type Context = { params: Promise<{ runId: string }> };
export async function GET(request: Request, context: Context) {
  return dispatch(request, 'get', (await context.params).runId);
}
export async function DELETE(request: Request, context: Context) {
  return dispatch(request, 'delete', (await context.params).runId);
}
