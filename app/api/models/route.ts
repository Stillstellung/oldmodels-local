import { runtimeCatalog } from '../../../services/http/catalog.mjs';
export function GET() {
  return Response.json(runtimeCatalog(), { headers: { 'Cache-Control': 'no-store' } });
}
