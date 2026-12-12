import { mediaApi } from '../../../lib/media-api';
export const runtime='nodejs';
export function GET(request:Request) { return mediaApi(request); }
export function POST(request:Request) { return mediaApi(request); }
