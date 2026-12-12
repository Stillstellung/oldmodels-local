/* Generated from contracts/*.schema.json. Do not edit. */

export interface AccessionManifest {
  contract_version: "0.1.0";
  accession_id: string;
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
  acquired_at: string;
  /**
   * @minItems 1
   */
  artifacts: [
    {
      component_id: string;
      role: "generator" | "decoder" | "text-encoder" | "tokenizer" | "configuration" | "runtime" | "license";
      relative_path: string;
      source_url: string;
      source_revision: string;
      sha256: string;
      byte_size: number;
      /**
       * @minItems 1
       */
      license_evidence: [string, ...string[]];
    },
    ...{
      component_id: string;
      role: "generator" | "decoder" | "text-encoder" | "tokenizer" | "configuration" | "runtime" | "license";
      relative_path: string;
      source_url: string;
      source_revision: string;
      sha256: string;
      byte_size: number;
      /**
       * @minItems 1
       */
      license_evidence: [string, ...string[]];
    }[]
  ];
  rights_status: "unreviewed" | "unresolved" | "cleared-for-service";
  rights_memo: string | null;
  notes: string;
}
