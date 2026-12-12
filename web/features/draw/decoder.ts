import { sampleLatent, verifiedFloat32 } from '../early-neural/decoder-utils.ts';

const hiddenSize = 256;
const latentSize = 10;
const patchSize = 5;
const side = 28;
const gates = 4 * hiddenSize;
const lstmBias = (latentSize + hiddenSize) * gates;
const attentionWeights = lstmBias + gates;
const patchWeights = attentionWeights + (hiddenSize + 1) * 5;
const floatCount = patchWeights + (hiddenSize + 1) * patchSize * patchSize;
const round = Math.fround;

export function verifiedWeights(bytes: ArrayBuffer) {
  return verifiedFloat32(bytes, floatCount, 'b1e662e6d1fa4ae6d64e90065f8107b6bb0f332201e9eb8ab88cf0ce5f088a0a', 'DRAW');
}

// The export stores each matrix in [input, output] order, then its bias vector.
function project(input: Float32Array, weights: Float32Array, offset: number, size: number) {
  const result = new Float32Array(size);
  for (const value of input) {
    for (let j = 0; j < size; j++) result[j] += value * weights[offset++];
  }
  for (let j = 0; j < size; j++) result[j] += weights[offset + j];
  return result;
}

function sigmoid(value: number) {
  return round(1 / (1 + Math.exp(-value)));
}

// Each normalized row maps one patch coordinate to the 28 canvas coordinates.
function filters(center: number, delta: number, variance: number) {
  const bank = new Float32Array(patchSize * side);
  for (let i = 0; i < patchSize; i++) {
    const mean = round(center + round((i - 2.5) * delta));
    let sum = 0;
    for (let x = 0; x < side; x++) {
      const diff = round(x - mean);
      const value = round(Math.exp(round(-round(diff * diff) / (2 * variance))));
      bank[i * side + x] = value;
      sum += value;
    }
    const normalizer = Math.max(round(sum), 1e-8);
    for (let x = 0; x < side; x++) bank[i * side + x] /= normalizer;
  }
  return bank;
}

function writePatch(canvas: Float32Array, patch: Float32Array, attention: Float32Array) {
  const [gx, gy, logVariance, logDelta, logGamma] = attention;
  // Preserve the checkpoint-era Python 2 attention geometry.
  const delta = round(6 * round(Math.exp(logDelta)));
  const variance = round(Math.exp(logVariance));
  const fx = filters(round(14 * round(1 + gx)), delta, variance);
  const fy = filters(round(14 * round(1 + gy)), delta, variance);
  const gamma = round(Math.exp(logGamma));
  // Write fy.T @ (patch @ fx) into the canvas.
  const rows = new Float32Array(patchSize * side);
  for (let i = 0; i < patchSize; i++) {
    for (let x = 0; x < side; x++) {
      let sum = 0;
      for (let j = 0; j < patchSize; j++) sum += patch[i * patchSize + j] * fx[j * side + x];
      rows[i * side + x] = sum;
    }
  }
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      let sum = 0;
      for (let i = 0; i < patchSize; i++) sum += fy[i * side + y] * rows[i * side + x];
      canvas[y * side + x] += round(round(sum) / gamma);
    }
  }
}

export function decodeDigit(weights: Float32Array, seed: number): Uint8Array {
  if (weights.length !== floatCount) throw new Error('Unexpected DRAW weight dimensions.');
  const input = new Float32Array(latentSize + hiddenSize);
  input.set(sampleLatent(seed, latentSize)); // The same noise vector drives all ten steps.
  const hidden = input.subarray(latentSize);
  const cell = new Float32Array(hiddenSize);
  const canvas = new Float32Array(side * side);
  for (let step = 0; step < 10; step++) {
    const activation = project(input, weights, 0, gates);
    for (let j = 0; j < hiddenSize; j++) {
      const update = round(sigmoid(activation[j]) * round(Math.tanh(activation[hiddenSize + j])));
      const forget = sigmoid(round(activation[2 * hiddenSize + j] + 1));
      cell[j] = round(forget * cell[j]) + update;
      hidden[j] = sigmoid(activation[3 * hiddenSize + j]) * round(Math.tanh(cell[j]));
    }
    const attention = project(hidden, weights, attentionWeights, 5);
    const patch = project(hidden, weights, patchWeights, patchSize * patchSize);
    writePatch(canvas, patch, attention);
  }
  // Uint8ClampedArray matches NumPy rint's ties-to-even conversion.
  const pixels = Uint8ClampedArray.from(canvas, value => round(255 * sigmoid(value)));
  return new Uint8Array(pixels.buffer);
}
