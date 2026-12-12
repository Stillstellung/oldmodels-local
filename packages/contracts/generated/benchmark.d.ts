/* Generated from contracts/*.schema.json. Do not edit. */

export interface BenchmarkRecord {
  contract_version: "0.1.0";
  sample_id: string;
  run_id: string;
  attempt_id: string;
  model_id:
    | "sd-1-4"
    | "dalle-mini"
    | "vqgan-clip"
    | "deepdream"
    | "stylegan"
    | "laion400m"
    | "pix2pix"
    | "disco-diffusion"
    | "controlnet"
    | "dcgan"
    | "dalle-mega"
    | "efros-leung"
    | "image-quilting"
    | "deep-belief-net"
    | "original-vae"
    | "original-gan"
    | "draw"
    | "biggan"
    | "ganbreeder"
    | "sdxl"
    | "aligndraw"
    | "attngan-coco";
  runtime_id: string;
  preset_id: string;
  gpu_type: string;
  container_digest: string;
  start_kind: "cold" | "warm";
  outcome: "succeeded" | "failed" | "cancelled" | "rejected";
  image_count: number;
  created_at: string;
  timing_seconds: {
    queue: number | null;
    container_start: number | null;
    model_load: number | null;
    compile: number | null;
    inference: number | null;
    review: number | null;
    total_wall: number | null;
    billed_gpu: number | null;
  };
  peak_vram_bytes: number | null;
  billed_cost_usd: number | null;
  error_code: string | null;
  measurement_kind: "measured" | "fixture";
}
