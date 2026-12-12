export type Timing = {model_id:string;runtime_id:string;preset_id:string;dispatch_p50:number;dispatch_p95:number};
export function matchingTiming(body:unknown, run:{model_id:string;runtime_id:string;preset_id:string}):Timing|null {
  if (!body || typeof body !== 'object' || !Array.isArray((body as {items?:unknown}).items)) return null;
  const candidate = (body as {items:Timing[]}).items.find(item => item && item.model_id === run.model_id && item.runtime_id === run.runtime_id && item.preset_id === run.preset_id);
  return candidate && Number.isFinite(candidate.dispatch_p50) && candidate.dispatch_p50 >= 0 && Number.isFinite(candidate.dispatch_p95) && candidate.dispatch_p95 >= candidate.dispatch_p50 ? candidate : null;
}
export function timingRange(timing:Timing):string {
  const lower = Math.max(10,Math.round(timing.dispatch_p50/10)*10), upper = Math.max(lower,Math.ceil(timing.dispatch_p95/10)*10);
  return lower === upper ? `${lower} seconds` : `${lower}–${upper} seconds`;
}
