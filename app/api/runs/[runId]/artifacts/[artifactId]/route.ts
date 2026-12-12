import { artifactResponse } from '../../../../../../services/http/runtime.mjs';
export const runtime = 'nodejs';
export async function GET(request: Request, context: { params: Promise<{ runId: string; artifactId: string }> }) {
  const { runId, artifactId } = await context.params;
  return artifactResponse(request, runId, artifactId);
}
