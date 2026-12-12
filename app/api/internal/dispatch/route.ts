import { dispatchInternal } from '../../../../services/http/runtime.mjs';
export const runtime = 'nodejs';
export const maxDuration = 60;
export async function POST(request: Request) { return dispatchInternal(request); }
