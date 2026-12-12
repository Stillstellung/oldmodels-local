import { savedLibrary } from '../../../../../lib/saved-library';
export const runtime = 'nodejs';
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return savedLibrary(request, 'remove', (await context.params).id);
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return savedLibrary(request, 'recipe', (await context.params).id);
}
