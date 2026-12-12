import { healthInternal } from '../../../../services/http/runtime.mjs';
export const runtime = 'nodejs';
export const maxDuration = 15;
export async function GET(request: Request) { return healthInternal(request); }
