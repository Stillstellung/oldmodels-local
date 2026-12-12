import { savedLibrary } from '../../../../lib/saved-library';
export const runtime = 'nodejs';
export const GET = (request: Request) => savedLibrary(request, 'list');
export const POST = (request: Request) => savedLibrary(request, 'save');
