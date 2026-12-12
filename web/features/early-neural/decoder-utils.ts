export async function verifiedFloat32(bytes: ArrayBuffer, floatCount: number, expectedHash: string, model: string): Promise<Float32Array> {
  if (bytes.byteLength !== floatCount * 4) throw new Error(`The ${model} weights are incomplete.`);
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(sum, x => x.toString(16).padStart(2, '0')).join('') !== expectedHash) {
    throw new Error(`The ${model} weights failed the archive checksum.`);
  }
  // Read the file's byte order explicitly, including on big-endian hosts.
  const view = new DataView(bytes);
  return Float32Array.from({ length: floatCount }, (_, i) => view.getFloat32(i * 4, true));
}

// Match legacy NumPy RandomState: MT19937, 53-bit uniforms and polar normal pairs.
export function sampleLatent(seed: number, dimensions: number): Float32Array {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Invalid digit seed.');
  const state = new Uint32Array(624);
  state[0] = seed;
  for (let i = 1; i < state.length; i++) {
    const prev = state[i - 1];
    state[i] = Math.imul(1812433253, prev ^ (prev >>> 30)) + i;
  }

  let index = state.length;
  function nextWord() {
    if (index === state.length) {
      for (let i = 0; i < state.length; i++) {
        const bits = (state[i] & 0x80000000) | (state[(i + 1) % 624] & 0x7fffffff);
        state[i] = state[(i + 397) % 624] ^ (bits >>> 1) ^ ((bits & 1) ? 0x9908b0df : 0);
      }
      index = 0;
    }
    let word = state[index++];
    word ^= word >>> 11;
    word ^= (word << 7) & 0x9d2c5680;
    word ^= (word << 15) & 0xefc60000;
    return (word ^ (word >>> 18)) >>> 0;
  }
  function uniform() {
    return ((nextWord() >>> 5) * 67108864 + (nextWord() >>> 6)) / 9007199254740992;
  }

  const latent = new Float32Array(dimensions);
  for (let i = 0; i < latent.length;) {
    const x = 2 * uniform() - 1;
    const y = 2 * uniform() - 1;
    const radius = x * x + y * y;
    if (radius >= 1 || radius === 0) continue;
    const scale = Math.sqrt(-2 * Math.log(radius) / radius);
    latent[i++] = y * scale;
    latent[i++] = x * scale;
  }
  return latent;
}
