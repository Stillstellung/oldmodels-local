/* Generated from contracts/*.schema.json. Do not edit. */

export type Run = {
  contract_version: "0.1.0";
  run_id: string;
  principal_kind: "anonymous" | "verified";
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
  accession_id: string;
  runtime_id: string;
  preset_id: string;
  status:
    | "validating"
    | "queued"
    | "starting"
    | "running"
    | "reviewing"
    | "succeeded"
    | "rejected"
    | "failed"
    | "cancelled"
    | "expired";
  created_at: string;
  updated_at: string;
  expires_at: string;
  cancel_requested: boolean;
  progress: Progress | null;
  wait_estimate_seconds: number | null;
  /**
   * @maxItems 4
   */
  artifacts: Artifact[];
  preview: Artifact | null;
  recipe: Recipe | null;
  error: Error | null;
} & {
  contract_version: "0.1.0";
  run_id: string;
  principal_kind: "anonymous" | "verified";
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
  accession_id: string;
  runtime_id: string;
  preset_id: string;
  status:
    | "validating"
    | "queued"
    | "starting"
    | "running"
    | "reviewing"
    | "succeeded"
    | "rejected"
    | "failed"
    | "cancelled"
    | "expired";
  created_at: string;
  updated_at: string;
  expires_at: string;
  cancel_requested: boolean;
  progress: Progress | null;
  wait_estimate_seconds: number | null;
  /**
   * @maxItems 4
   */
  artifacts: Artifact[];
  preview: Artifact | null;
  recipe: Recipe | null;
  error: Error | null;
} & {
  contract_version: "0.1.0";
  run_id: string;
  principal_kind: "anonymous" | "verified";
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
  accession_id: string;
  runtime_id: string;
  preset_id: string;
  status:
    | "validating"
    | "queued"
    | "starting"
    | "running"
    | "reviewing"
    | "succeeded"
    | "rejected"
    | "failed"
    | "cancelled"
    | "expired";
  created_at: string;
  updated_at: string;
  expires_at: string;
  cancel_requested: boolean;
  progress: Progress | null;
  wait_estimate_seconds: number | null;
  /**
   * @maxItems 4
   */
  artifacts: Artifact[];
  preview: Artifact | null;
  recipe: Recipe | null;
  error: Error | null;
};
export type Recipe = {} & {
  contract_version: "0.1.0";
  run_id: string;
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
  accession_id: string;
  runtime_id: string;
  preset_id: string;
  /**
   * @minItems 1
   * @maxItems 4
   */
  seeds: [number, ...number[]];
  parameters:
    | {
        model_id: "sd-1-4";
        width: 512;
        height: 512;
        image_count: 1;
        steps: number;
        guidance_scale: number;
        sampler: "plms";
      }
    | {
        model_id: "dalle-mini";
        width: 256;
        height: 256;
        image_count: 1 | 4;
      }
    | {
        model_id: "vqgan-clip";
        width: 256;
        height: 256;
        image_count: 1;
        iterations: number;
      }
    | {
        model_id: "deepdream";
        width: 512;
        height: 512;
        image_count: 1;
        iterations_per_octave: number;
        octaves: number;
      }
    | {
        model_id: "deepdream";
        width: 512 | 1024;
        height: 512 | 1024;
        image_count: 1;
        iterations_per_octave: number;
        octaves: number;
        network_id:
          | "bvlc-googlenet"
          | "places365-googlenet"
          | "places365-alexnet"
          | "bvlc-alexnet"
          | "places205-alexnet"
          | "imagenet-vgg16"
          | "imagenet-vgg19";
        end_layer:
          | "inception_3b/output"
          | "inception_4c/output"
          | "inception_5a/output"
          | "conv3"
          | "conv4"
          | "conv5"
          | "conv3_3"
          | "conv4_3"
          | "conv5_3"
          | "conv3_4"
          | "conv4_4"
          | "conv5_4";
        octave_scale: number;
        step_size: number;
        jitter: number;
      }
    | {
        model_id: "stylegan";
        width: 1024;
        height: 1024;
        image_count: 1;
        truncation_psi: 0.7;
        truncation_cutoff: 8;
        randomize_noise: false;
      }
    | {
        model_id: "dcgan";
        width: 64;
        height: 64;
        image_count: 1;
      }
    | {
        model_id: "laion400m";
        width: 256;
        height: 256;
        image_count: 1;
        steps: 50;
        guidance_scale: 5;
        eta: 0;
      }
    | {
        model_id: "pix2pix";
        width: 256;
        height: 256;
        image_count: 1;
        direction: "BtoA";
        eval_mode: true;
      }
    | {
        model_id: "pix2pix";
        width: 256;
        height: 256;
        image_count: 1;
        direction: "AtoB";
      }
    | {
        model_id: "controlnet";
        width: 512;
        height: 512;
        image_count: 1;
        steps: 20;
        guidance_scale: 7.5;
        control_strength: number;
        canny_low_threshold: 100;
        canny_high_threshold: 200;
        sampler: "ddim";
        control_mode?: "canny" | "qr-monster";
      }
    | {
        model_id: "disco-diffusion";
        width: 512;
        height: 384;
        image_count: 1;
        steps: 50;
        skip_steps: 10;
        cutn_batches: 1;
        eta: 0.8;
        clip_guidance_scale: 5000;
        use_secondary_model: true;
      }
    | {
        model_id: "stylegan";
        width: 1024;
        height: 1024;
        image_count: 1;
        truncation_psi: number;
        truncation_cutoff: 8;
        randomize_noise: false;
        mode: "single" | "mix" | "blend";
        secondary_seed: number;
        mix_scale: "coarse" | "middle" | "fine";
        blend_amount: number;
        noise_seed: number | null;
      }
    | {
        model_id: "stylegan";
        width: 256 | 512;
        height: 256 | 384;
        image_count: 1;
        truncation_psi: number;
        truncation_cutoff: 8;
        randomize_noise: false;
        mode: "single" | "mix" | "blend";
        secondary_seed: number;
        mix_scale: "coarse" | "middle" | "fine";
        blend_amount: number;
        noise_seed: number | null;
        domain: "cats" | "bedrooms" | "cars";
      }
    | {
        model_id: "dalle-mega";
        width: 256;
        height: 256;
        image_count: 1;
      }
    | {
        model_id: "efros-leung";
        width: 128;
        height: 128;
        image_count: 1;
      }
    | {
        model_id: "image-quilting";
        width: 128;
        height: 128;
        image_count: 1;
      }
    | {
        model_id: "draw";
        width: 28;
        height: 28;
        image_count: 1;
      }
    | {
        model_id: "original-vae";
        width: 28;
        height: 28;
        image_count: 1;
      }
    | {
        model_id: "biggan";
        width: 512;
        height: 512;
        image_count: 1;
        class_id: number;
        secondary_class_id?: number;
        class_mix?: number;
        truncation: number;
        tertiary_class_id?: number;
        tertiary_class_mix?: number;
      }
    | {
        model_id: "ganbreeder";
        width: 256;
        height: 256;
        image_count: 1;
        truncation: 0.5;
        /**
         * @minItems 140
         * @maxItems 140
         */
        latent: [
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          ...number[]
        ];
        /**
         * @minItems 1
         * @maxItems 64
         */
        class_weights: [
          {
            class_id: number;
            weight: number;
          },
          ...{
            class_id: number;
            weight: number;
          }[]
        ];
        operation: "random" | "variation" | "mix" | "replay";
        /**
         * @maxItems 8
         */
        parent_ids: string[];
        /**
         * @maxItems 8
         */
        parent_weights?: number[];
      }
    | {
        model_id: "sdxl";
        width: 1024;
        height: 1024;
        image_count: 1;
        steps: 25;
        guidance_scale: 7.5;
        sampler: "euler";
      }
    | {
        model_id: "sdxl";
        width: 1024;
        height: 1024;
        image_count: 1;
        steps: 40;
        guidance_scale: 7.5;
        sampler: "euler";
        refiner: true;
        denoising_split: 0.8;
      }
    | {
        model_id: "sd-1-4";
        width: 512;
        height: 512;
        image_count: 1;
        steps: 50;
        guidance_scale: 7.5;
        sampler: "ddim";
        image_mode: "init";
        denoising_strength: number;
      }
    | {
        model_id: "laion400m";
        width: 256;
        height: 256;
        image_count: 1;
        steps: 50;
        guidance_scale: 5;
        eta: 0;
        image_mode: "init";
        denoising_strength: number;
      }
    | {
        model_id: "disco-diffusion";
        width: 512;
        height: 384;
        image_count: 1;
        steps: 50;
        skip_steps: number;
        cutn_batches: 1;
        eta: 0.8;
        clip_guidance_scale: 5000;
        use_secondary_model: true;
        image_mode: "init";
        denoising_strength: number;
        init_scale: 0;
      }
    | {
        model_id: "vqgan-clip";
        width: 256;
        height: 256;
        image_count: 1;
        iterations: 100;
        image_mode: "init";
      }
    | {
        model_id: "sdxl";
        width: 1024;
        height: 1024;
        image_count: 1;
        steps: 25;
        guidance_scale: 7.5;
        sampler: "euler";
        image_mode: "init";
        denoising_strength: number;
      }
    | {
        model_id: "sdxl";
        width: 1024;
        height: 1024;
        image_count: 1;
        steps: 40;
        guidance_scale: 7.5;
        sampler: "euler";
        refiner: true;
        denoising_split: 0.8;
        image_mode: "init";
        denoising_strength: number;
      }
    | {
        model_id: "aligndraw";
        width: 32;
        height: 32;
        image_count: 1;
      }
    | {
        model_id: "attngan-coco";
        width: 256;
        height: 256;
        image_count: 1;
      };
  fidelity: "reference-implementation" | "verified-port" | "reconstruction";
  created_at: string;
  policy_version: string;
  environment: {
    execution?: {
      profile: string;
      tier: "verified-profile" | "local-port";
      /**
       * @maxItems 32
       */
      deviations: string[];
    };
    /**
     * OCI digest when available; null when the provider exposes only an immutable image ID, which is recorded in framework_versions.
     */
    container_digest: string | null;
    gpu_type: string;
    framework_versions: {
      [k: string]: string;
    };
    precision: string;
  };
  /**
   * @minItems 1
   */
  components: [
    {
      component_id: string;
      role: "generator" | "decoder" | "text-encoder" | "tokenizer" | "configuration" | "runtime";
      sha256: string;
    },
    ...{
      component_id: string;
      role: "generator" | "decoder" | "text-encoder" | "tokenizer" | "configuration" | "runtime";
      sha256: string;
    }[]
  ];
  /**
   * @minItems 1
   * @maxItems 4
   */
  outputs: [
    {
      artifact_id: string;
      sha256: string;
      seed: number;
      width: number;
      height: number;
    },
    ...{
      artifact_id: string;
      sha256: string;
      seed: number;
      width: number;
      height: number;
    }[]
  ];
  input:
    | {
        kind: "text";
        prompt: string;
      }
    | {
        kind: "image";
        source_image_id: string;
        source_image_sha256?: string;
      }
    | {
        kind: "image_text";
        prompt: string;
        source_image_id: string;
        source_image_sha256: string;
      }
    | {
        kind: "latent";
      };
  source_image_sha256: string | null;
};

export interface Comparison {
  contract_version: "0.1.0";
  comparison_id: string;
  created_at: string;
  status: "active" | "succeeded" | "partial" | "failed" | "cancelled";
  /**
   * @minItems 2
   * @maxItems 3
   */
  runs: [Run, Run, ...Run[]];
}
export interface Progress {
  completed: number;
  total: number;
  unit: "steps" | "iterations" | "images";
}
export interface Artifact {
  artifact_id: string;
  download_url: string;
  url_expires_at: string;
  media_type: "image/png";
  width: number;
  height: number;
  sha256: string;
  byte_size: number;
  review_status: "passed";
}
export interface Error {
  code:
    | "invalid_request"
    | "prompt_too_long"
    | "unsupported_parameters"
    | "model_unavailable"
    | "quota_exceeded"
    | "budget_exhausted"
    | "queue_full"
    | "not_found"
    | "idempotency_conflict"
    | "policy_blocked"
    | "policy_unavailable"
    | "worker_failed"
    | "timed_out"
    | "cancelled"
    | "expired"
    | "internal_error";
  message: string;
  retryable: boolean;
  retry_after_seconds: number | null;
  field: string | null;
}
