import { mediaApi } from '../../../../../lib/media-api';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{id:string;role:string}>}) {
  const {id,role}=await params;
  return mediaApi(request,id,role);
}
