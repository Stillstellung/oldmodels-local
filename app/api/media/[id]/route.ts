import { mediaApi } from '../../../../lib/media-api';
export const runtime='nodejs';
type Context = {params:Promise<{id:string}>};
export async function GET(request:Request,{params}:Context) {return mediaApi(request,(await params).id);}
export async function DELETE(request:Request,{params}:Context) {return mediaApi(request,(await params).id);}
