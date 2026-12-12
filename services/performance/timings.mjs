const duration=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=900?value:null;
const between=(a,b)=>{const seconds=(Date.parse(a)-Date.parse(b))/1000;return Number.isFinite(seconds)&&seconds>=0&&seconds<=86400?seconds:null;};
export function measuredTiming(run,attempt,receipt,now=new Date()) {
 const timings=receipt?.timings??receipt??{};
 return {modelId:run.request.model_id,runtimeId:run.request.runtime_id,presetId:run.request.preset_id,
  queueSeconds:between(attempt.created_at,run.created_at),dispatchSeconds:between(now.toISOString(),attempt.created_at),
  workerSeconds:duration(receipt?.total_function_seconds),loadSeconds:duration(timings.load_seconds),
  compileSeconds:duration(timings.compile_seconds),inferenceSeconds:duration(timings.inference_seconds)};
}
export function createPerformanceRecorder(db) {
 return async(run,attempt,receipt,now)=>{
  const t=measuredTiming(run,attempt,receipt,now);
  await db.query(`INSERT INTO generation_timings(attempt_id,run_id,model_id,runtime_id,preset_id,observed_at,
   queue_seconds,dispatch_seconds,worker_seconds,load_seconds,compile_seconds,inference_seconds)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(attempt_id) DO NOTHING`,
   [attempt.id,run.id,t.modelId,t.runtimeId,t.presetId,now.toISOString(),t.queueSeconds,t.dispatchSeconds,t.workerSeconds,t.loadSeconds,t.compileSeconds,t.inferenceSeconds]);
 };
}
export async function performanceSummary(db) {
 return (await db.query(`SELECT model_id,runtime_id,preset_id,count(*)::int AS samples,
  count(worker_seconds)::int AS worker_samples,count(load_seconds)::int AS load_samples,count(inference_seconds)::int AS inference_samples,
  percentile_cont(0.5) WITHIN GROUP(ORDER BY queue_seconds) AS queue_p50,
  percentile_cont(0.5) WITHIN GROUP(ORDER BY dispatch_seconds) AS dispatch_p50,
  percentile_cont(0.95) WITHIN GROUP(ORDER BY dispatch_seconds) AS dispatch_p95,
  percentile_cont(0.5) WITHIN GROUP(ORDER BY worker_seconds) AS worker_p50,
  percentile_cont(0.5) WITHIN GROUP(ORDER BY load_seconds) AS load_p50,
  percentile_cont(0.5) WITHIN GROUP(ORDER BY compile_seconds) AS compile_p50,
  percentile_cont(0.5) WITHIN GROUP(ORDER BY inference_seconds) AS inference_p50
  FROM generation_timings t JOIN runs r ON r.id=t.run_id AND r.state='succeeded' WHERE observed_at>now()-interval '14 days'
  GROUP BY model_id,runtime_id,preset_id ORDER BY model_id,preset_id`)).rows;
}

/** Public aggregates deliberately exclude run/account identifiers and low-sample groups. */
export async function publicPerformanceSummary(db) {
 const {rows}=await db.query(`SELECT t.model_id,t.runtime_id,t.preset_id,
  percentile_cont(0.5) WITHIN GROUP(ORDER BY t.dispatch_seconds) AS dispatch_p50,
  percentile_cont(0.95) WITHIN GROUP(ORDER BY t.dispatch_seconds) AS dispatch_p95
  FROM generation_timings t JOIN runs r ON r.id=t.run_id AND r.state='succeeded'
  WHERE t.observed_at>now()-interval '14 days' AND t.dispatch_seconds IS NOT NULL
  GROUP BY t.model_id,t.runtime_id,t.preset_id HAVING count(*)>=5
  ORDER BY t.model_id,t.runtime_id,t.preset_id`);
 return rows.filter(row=>typeof row.model_id==='string'&&typeof row.runtime_id==='string'&&typeof row.preset_id==='string'&&
  Number.isFinite(row.dispatch_p50)&&row.dispatch_p50>=0&&Number.isFinite(row.dispatch_p95)&&row.dispatch_p95>=row.dispatch_p50)
  .map(row=>({model_id:row.model_id,runtime_id:row.runtime_id,preset_id:row.preset_id,dispatch_p50:row.dispatch_p50,dispatch_p95:row.dispatch_p95}));
}
