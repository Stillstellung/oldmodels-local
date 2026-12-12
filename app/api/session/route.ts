import { dispatch } from '../../../services/http/runtime.mjs';
export const runtime = 'nodejs';
export async function POST(request: Request) { return dispatch(request, 'session'); }
