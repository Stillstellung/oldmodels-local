/** Runtime profiles: which execution environment a receipt is allowed to attest.
 *
 * Distinct runtimes are distinct identities. A recipe must keep proving what
 * actually produced an image, so this module never relaxes a check: it selects
 * between explicit, named sets of expectations. Artifact pins (weight and code
 * SHA-256) are deliberately NOT here. They are identical in every profile and
 * stay literal in the admission modules, because the bytes do not change when
 * the hardware does.
 *
 * `modal-t4` reproduces the original literals exactly and is the default, so
 * behaviour is unchanged unless a deployment opts in.
 *
 * `kubernetes-ampere` covers self-hosted GPUs. It does not hardcode a card,
 * because the chart is meant to install on arbitrary hardware. Instead the
 * operator declares the GPU via OLD_MODELS_EXPECTED_GPU and the receipt must
 * match it, which preserves the provenance property without pinning one model
 * of GPU. Deviations from the reference runtime are enumerated and the worker
 * is required to declare them.
 */

export const DEFAULT_PROFILE = 'modal-t4';

/** Provider image identifier. Modal supplies MODAL_IMAGE_ID; the Kubernetes
 * port derives the same shape from the OCI image digest. The field name in the
 * receipt remains `modal_image_id` for now: renaming it would rewrite stored
 * recipes as well as 13 verifiers, which is not worth doing for cosmetics. */
const IMAGE_ID = /^im-[A-Za-z0-9_-]{1,200}$/;

const PROFILES = Object.freeze({
  'modal-t4': {
    label: 'Modal T4/L4 reference runtime',
    models: {
      'sd-1-4': {
        runtime_id: 'sd14-compvis-plms-t4-v1',
        gpu: /\bT4\b/,
        precision: 'autocast',
        versions: { torch: '1.11.0', transformers: '4.19.2', diffusers: '0.3.0', numpy: '1.23.5', 'pytorch-lightning': '1.4.2' },
        deviations: null,
      },
      'dalle-mini': {
        runtime_id: 'dalle-mini-jax0430-t4-fp32-v1',
        gpu: /\bT4\b/,
        precision: 'float32',
        versions: { jax: '0.4.30', jaxlib: '0.4.30', 'jax-cuda12-plugin': '0.4.30', 'jax-cuda12-pjrt': '0.4.30',
          flax: '0.8.5', transformers: '4.25.1', tokenizers: '0.13.3', numpy: '1.26.4', Pillow: '9.5.0',
          'dalle-mini': '0.1.1', 'vqgan-jax': '0.0.1' },
        safetyVersions: { torch: '1.11.0', transformers: '4.19.2', diffusers: '0.3.0' },
        deviations: null,
      },
      'vqgan-clip': {
        runtime_id: 'vqgan-clip-torch111-v1',
        gpu: /\bT4\b/,
        precision: 'VQGAN/latent float32; CLIP float16',
        versions: { torch: '1.11.0', torchvision: '0.12.0', numpy: '1.23.5', kornia: '0.6.4', omegaconf: '2.1.1', pillow: '9.5.0' },
        // The output review loads a second model in its own process, so its
        // dependency set is checked separately from the generator's.
        safetyVersions: { diffusers: '0.3.0', transformers: '4.19.2', torch: '1.11.0' },
        python: /^3\.10\.\d+$/,
        deviations: null,
      },
      stylegan: {
        runtime_id: 'stylegan-tf115-domains-v3',
        // The original receipt records the device description, not a plain name.
        gpu: /\bTesla T4\b/,
        precision: 'float32',
        // NGC names the package `tensorflow`; the reference image ships `tensorflow-gpu`.
        versions: { 'tensorflow-gpu': '1.15.5', numpy: '1.18.5', pillow: '8.4.0', scipy: '1.5.4' },
        python: /^3\.6\.9\s/,
        baseImageDigest: 'sha256:7ad742cbb2c77a40d0996ec08345dff54fe25f39428486e5f41c69db04b6d17b',
        deviations: null,
      },
    },
  },
  'kubernetes-ampere': {
    label: 'Self-hosted Kubernetes GPU runtime',
    models: {
      'sd-1-4': {
        runtime_id: 'sd14-compvis-plms-ampere-v1',
        // Declared by the operator, not hardcoded, so the chart stays portable.
        gpu: 'env:OLD_MODELS_EXPECTED_GPU',
        // fp32 weights exhaust an 8 GiB card at 512x512; measured 4.30 GiB peak in fp16.
        precision: 'autocast-fp16-weights',
        // The pinned PyPI wheel is CUDA 10.2 and carries no sm_86 kernels.
        versions: { torch: '1.11.0+cu113', transformers: '4.19.2', diffusers: '0.3.0', numpy: '1.23.5', 'pytorch-lightning': '1.4.2' },
        // The worker must own up to every departure from the reference runtime.
        deviations: [
          'fp16 UNet/VAE weights',
          'torch built for CUDA 11.3 (+cu113) instead of the pinned 10.2 wheel',
          'PT_GNU_STACK executable bit cleared on torch shared objects',
        ],
      },
      'dalle-mini': {
        runtime_id: 'dalle-mini-jax0430-ampere-fp32-v1',
        gpu: 'env:OLD_MODELS_EXPECTED_GPU',
        // The dependency set does not move for this card at all: the jax-cuda12
        // plugin already targets sm_86. The reviewer's torch has PT_GNU_STACK
        // cleared to load on a kernel >= 6.14, which changes no arithmetic and
        // no version string.
        precision: 'float32',
        versions: { jax: '0.4.30', jaxlib: '0.4.30', 'jax-cuda12-plugin': '0.4.30', 'jax-cuda12-pjrt': '0.4.30',
          flax: '0.8.5', transformers: '4.25.1', tokenizers: '0.13.3', numpy: '1.26.4', Pillow: '9.5.0',
          'dalle-mini': '0.1.1', 'vqgan-jax': '0.0.1' },
        safetyVersions: { torch: '1.11.0', transformers: '4.19.2', diffusers: '0.3.0' },
        // The one real departure, and it is one that makes the model better
        // behaved than the reference: measured, the same seed does not
        // reproduce the same image unless XLA is told not to autotune.
        deviations: [
          'XLA determinism flags set so a seed reproduces its image; the reference runtime left XLA free to autotune',
        ],
      },
      'vqgan-clip': {
        runtime_id: 'vqgan-clip-torch111-ampere-v1',
        gpu: 'env:OLD_MODELS_EXPECTED_GPU',
        // Unchanged: the latent stays float32 and CLIP stays half, which is
        // what the original orchestration does on any card.
        precision: 'VQGAN/latent float32; CLIP float16',
        // Same pins as the reference apart from the CUDA build, and the pinned
        // PyPI wheel is CUDA 10.2 with no sm_86 kernels at all.
        versions: { torch: '1.11.0+cu113', torchvision: '0.12.0+cu113', numpy: '1.23.5', kornia: '0.6.4', omegaconf: '2.1.1', pillow: '9.5.0' },
        safetyVersions: { diffusers: '0.3.0', transformers: '4.19.2', torch: '1.11.0+cu113' },
        python: /^3\.10\.\d+$/,
        deviations: [
          'torch and torchvision built for CUDA 11.3 (+cu113) instead of the pinned 10.2 wheels',
          'PT_GNU_STACK executable bit cleared on torch shared objects',
        ],
      },
      stylegan: {
        runtime_id: 'stylegan-tf115-ampere-v3',
        gpu: 'env:OLD_MODELS_EXPECTED_GPU',
        precision: 'float32',
        // Pillow and scipy are held at the reference pins by the image build. The
        // TensorFlow version is NVIDIA's rebuild of the same 1.15.5, and numpy is
        // whatever that container ships; both are recorded exactly rather than
        // waved through.
        versions: { tensorflow: '1.15.5+nv22.12', numpy: '1.21.1', pillow: '8.4.0', scipy: '1.5.4' },
        python: /^3\.8\.\d+\s/,
        baseImageDigest: 'sha256:d2f4b0dee36cc44456d9d95bf463d69a6cefb151a906a4cce4f4ca0dd2e25a1f',
        // Measured: the pinned CUDA 10.0 toolchain produced max 6.35e12 where
        // correct output is about [-1, 1], clipped by the uint8 transform into a
        // blank white image whose receipt was otherwise flawless.
        deviations: [
          'TensorFlow rebuilt by NVIDIA against CUDA 11.8; the pinned build targets CUDA 10.0, whose compiler cannot emit sm_86',
          'Python and numpy as shipped by the NVIDIA TF1 container rather than the original image',
        ],
      },
    },
  },
});

// These families retain their pinned T4/L4 builds unless the operator
// explicitly installs and enables a matching port for the selected model.
export const pinnedGpu = Object.freeze({
  'disco-diffusion': 'T4', laion400m: 'T4', sdxl: 'L4', 'dalle-mega': 'L4',
});

export function matchesPinnedGpu(modelId, gpu) {
  if (typeof gpu !== 'string') return false;
  return pinnedGpu[modelId] === 'T4' ? /\bT4\b/.test(gpu) : pinnedGpu[modelId] === 'L4' && /\bL4\b/.test(gpu);
}

function experimentalGpu(modelId, env) {
  const selected = (env.OLD_MODELS_EXPERIMENTAL_GPU_MODELS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (!selected.length) return null;
  if (profileName(env) !== 'kubernetes-ampere' || env.VERCEL || env.VERCEL_ENV ||
      !selected.every(id => Object.hasOwn(pinnedGpu, id))) throw new Error('Invalid experimental GPU selection');
  if (!selected.includes(modelId)) return null;
  const cuda113 = pinnedGpu[modelId] === 'T4';
  return {
    runtime_id: modelId + '-local-gpu-v1',
    gpu: 'env:OLD_MODELS_EXPECTED_GPU',
    precision: modelId === 'sdxl' ? 'fp16; original VAE upcast to fp32' : 'float32',
    versions: cuda113 ? { torch: '1.11.0+cu113', torchvision: '0.12.0+cu113' } : null,
    deviations: ['Local GPU instead of the pinned ' + pinnedGpu[modelId], ...(cuda113 ? [
      'torch and torchvision built for CUDA 11.3 (+cu113) instead of the pinned 10.2 wheels',
      'PT_GNU_STACK executable bit cleared on torch shared objects',
    ] : [])],
  };
}

export function acceptsPinnedGpuReceipt(modelId, receipt, profile = modelExpectations(modelId)) {
  if (!profile) return matchesPinnedGpu(modelId, receipt.gpu) &&
    receipt.runtime_profile_id !== modelId + '-local-gpu-v1';
  return receipt.runtime_profile_id === profile.runtime_id && profile.acceptsGpu(receipt.gpu) &&
    profile.acceptsDeviations(receipt.deviations) && profile.acceptsPrecision(receipt.precision);
}

export function profileName(env = process.env) {
  const name = env.OLD_MODELS_RUNTIME_PROFILE || DEFAULT_PROFILE;
  if (!Object.hasOwn(PROFILES, name)) throw new Error(`Unknown runtime profile: ${name}`);
  return name;
}

export function profileNames() { return Object.keys(PROFILES); }

/** Expectations for one model under the active profile.
 * Returns null when the profile does not describe the model, which means the
 * verifier keeps its own literals: the eight CPU families need no profile at
 * all, because their receipts are hardware-independent and already match.
 */
export function modelExpectations(modelId, env = process.env, imageInput = false) {
  const entry = experimentalGpu(modelId, env) ?? PROFILES[profileName(env)].models[modelId];
  if (!entry) return null;
  // The image input worker retains fp32 weights and uses autocast. The
  // memory-saving fp16 conversion belongs only to the text-to-image worker.
  const imageSD = imageInput && modelId === 'sd-1-4' && profileName(env) === 'kubernetes-ampere';
  const precision = imageSD ? 'autocast' : entry.precision;
  const deviations = imageSD ? entry.deviations.filter(item => item !== 'fp16 UNet/VAE weights') : entry.deviations;
  const expectedGpu = typeof entry.gpu === 'string' && entry.gpu.startsWith('env:')
    ? env[entry.gpu.slice(4)]?.trim()
    : entry.gpu;
  return {
    profile: profileName(env),
    runtime_id: entry.runtime_id,
    precision,
    versions: entry.versions,
    /** A second dependency set, for a model whose output review runs in its own
     * process with its own packages. Absent means the model has none. */
    safetyVersions: entry.safetyVersions ?? null,
    imageId: IMAGE_ID,
    requiredDeviations: deviations,
    /** The container that produced the result. Absent means the verifier keeps
     * whatever the admission module pinned. */
    baseImageDigest: entry.baseImageDigest ?? null,
    /** Some receipts record the interpreter, which differs when the runtime is a
     * different container. Absent from a profile entry means unchecked. */
    acceptsPython(value) {
      if (!entry.python) return true;
      return typeof value === 'string' && entry.python.test(value);
    },
    /** A receipt's GPU string must satisfy the profile. A RegExp comes from the
     * reference runtime; a plain string is the operator's declared hardware and
     * must appear verbatim. An unset declaration is a configuration error, not a
     * reason to accept anything. */
    acceptsGpu(value) {
      if (typeof value !== 'string' || !value) return false;
      if (expectedGpu instanceof RegExp) return expectedGpu.test(value);
      if (typeof expectedGpu === 'string' && expectedGpu) return value.includes(expectedGpu);
      return false;
    },
    acceptsPrecision(value) { return value === precision; },
    /** Under a non-reference profile the worker must declare its deviations. */
    acceptsDeviations(value) {
      if (!deviations) return true;
      return Array.isArray(value) && deviations.every(item => value.includes(item)) &&
        (!imageSD || !value.includes('fp16 UNet/VAE weights'));
    },
  };
}
