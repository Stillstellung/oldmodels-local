import { sourceImageResponse } from '../../../services/http/runtime.mjs';
export const runtime = 'nodejs';
export const maxDuration = 30;
export async function POST(request: Request) { return sourceImageResponse(request); }
export async function GET(request: Request) { return sourceImageResponse(request); }
export async function DELETE(request: Request) { return sourceImageResponse(request); }
