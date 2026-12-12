import { sampleLatent, verifiedFloat32 } from '../early-neural/decoder-utils.ts';

// Tensor order matches export_browser.py. Each matrix is [output, input], row-major.
export const decoderSha256 = 'b6a9f16a0d6ed966f57d837a0791986c00fd1fec9881c323a810f1cacad44afe';
const floatCount = (50 + 1) * 500 + (500 + 1) * 500 + (500 + 1) * 784;

export function verifiedWeights(bytes: ArrayBuffer) {
  return verifiedFloat32(bytes, floatCount, decoderSha256, 'VAE');
}

export function decodeDigit(weights: Float32Array, seed: number): Uint8Array {
  if (weights.length !== floatCount) throw new Error('Unexpected VAE weight dimensions.');
  let input = sampleLatent(seed, 50);
  let offset = 0;
  for (const units of [500, 500, 784]) {
    const output = new Float32Array(units);
    const bias = offset + units * input.length;
    for (let row = 0; row < units; row++) {
      let sum = 0;
      for (let col = 0; col < input.length; col++) {
        sum = Math.fround(sum + Math.fround(weights[offset++] * input[col]));
      }
      const value = Math.fround(sum + weights[bias + row]);
      output[row] = units === 784
        ? 1 / (1 + Math.exp(-value))
        : Math.max(value, 0) + Math.log1p(Math.exp(-Math.abs(value)));
    }
    offset = bias + units;
    input = output;
  }
  // The archival runtime truncates the scaled Bernoulli mean to an 8-bit intensity.
  return Uint8Array.from(input, probability => Math.fround(probability * 255));
}
