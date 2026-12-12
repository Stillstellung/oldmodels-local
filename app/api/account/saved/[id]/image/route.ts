import { savedLibrary } from '../../../../../../lib/saved-library';
export const runtime = 'nodejs';
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return savedLibrary(request, 'image', (await context.params).id);
}
