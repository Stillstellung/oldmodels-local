/**
 * Faithful, zero-dependency browser reconstructions of:
 * - Efros & Leung (1999): non-parametric neighborhood texture synthesis
 * - Efros & Freeman (2001): image quilting with minimum-error boundary cut
 */

export type RgbaImage = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, maxExclusive: number): number {
  return Math.floor(rng() * maxExclusive);
}

function validateSource(source: RgbaImage, minSide: number): void {
  if (!Number.isInteger(source.width) || !Number.isInteger(source.height) || source.width < minSide || source.height < minSide) {
    throw new RangeError(`Source image must be at least ${minSide}x${minSide} pixels.`);
  }
  if (source.data.length < source.width * source.height * 4) {
    throw new RangeError('Source RGBA buffer is smaller than width * height * 4.');
  }
}

function toFloatRgb(source: RgbaImage): Float32Array {
  const pixels = source.width * source.height;
  const rgb = new Float32Array(pixels * 3);
  for (let i = 0; i < pixels; i++) {
    rgb[i * 3] = source.data[i * 4] / 255;
    rgb[i * 3 + 1] = source.data[i * 4 + 1] / 255;
    rgb[i * 3 + 2] = source.data[i * 4 + 2] / 255;
  }
  return rgb;
}

/** Dynamic-programming cumulative seam costs from each cell to the bottom row. */
export function computeSeamCosts(error: Float64Array, height: number, width: number): {
  costs: Float64Array;
  nextCol: Int32Array;
} {
  const costs = new Float64Array(error);
  const nextCol = new Int32Array(height * width);
  for (let y = height - 2; y >= 0; y--) {
    const row = y * width;
    const below = (y + 1) * width;
    for (let x = 0; x < width; x++) {
      const lo = Math.max(0, x - 1);
      const hi = Math.min(width - 1, x + 1);
      let best = lo;
      let bestVal = costs[below + lo];
      for (let c = lo + 1; c <= hi; c++) {
        const val = costs[below + c];
        if (val < bestVal) {
          bestVal = val;
          best = c;
        }
      }
      costs[row + x] += bestVal;
      nextCol[row + x] = best;
    }
  }
  return { costs, nextCol };
}

function traceSeam(nextCol: Int32Array, height: number, width: number, startY: number, startX: number): Int32Array {
  const path = new Int32Array(height).fill(-1);
  path[startY] = startX;
  for (let y = startY + 1; y < height; y++) {
    path[y] = nextCol[(y - 1) * width + path[y - 1]];
  }
  return path;
}

function overlapKeepMask(error: Float64Array, height: number, width: number, top: number, left: number): Uint8Array {
  const keep = new Uint8Array(height * width);
  if (top > 0 && left > 0) {
    const vertErr = new Float64Array(height * left);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < left; x++) vertErr[y * left + x] = error[y * width + x];
    }
    const { costs: vc, nextCol: vl } = computeSeamCosts(vertErr, height, left);

    // Transpose top overlap strip (top x width -> width x top) for horizontal cut.
    const horizErr = new Float64Array(width * top);
    for (let y = 0; y < top; y++) {
      for (let x = 0; x < width; x++) horizErr[x * top + y] = error[y * width + x];
    }
    const { costs: hc, nextCol: hl } = computeSeamCosts(horizErr, width, top);

    let bestY = 0;
    let bestX = 0;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let y = 0; y < top; y++) {
      for (let x = 0; x < left; x++) {
        const cost = vc[y * left + x] + hc[x * top + y] - error[y * width + x];
        if (cost < bestCost) {
          bestCost = cost;
          bestY = y;
          bestX = x;
        }
      }
    }
    const vertical = traceSeam(vl, height, left, bestY, bestX);
    const horizontal = traceSeam(hl, width, top, bestX, bestY);
    for (let y = 0; y <= bestY; y++) {
      for (let x = 0; x <= bestX; x++) keep[y * width + x] = 1;
    }
    for (let y = bestY; y < height; y++) {
      for (let x = 0; x <= vertical[y]; x++) keep[y * width + x] = 1;
    }
    for (let x = bestX; x < width; x++) {
      for (let y = 0; y <= horizontal[x]; y++) keep[y * width + x] = 1;
    }
  } else if (left > 0) {
    const vertErr = new Float64Array(height * left);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < left; x++) vertErr[y * left + x] = error[y * width + x];
    }
    const { costs, nextCol } = computeSeamCosts(vertErr, height, left);
    let startX = 0;
    for (let x = 1; x < left; x++) if (costs[x] < costs[startX]) startX = x;
    const seam = traceSeam(nextCol, height, left, 0, startX);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x <= seam[y]; x++) keep[y * width + x] = 1;
    }
  } else if (top > 0) {
    const horizErr = new Float64Array(width * top);
    for (let y = 0; y < top; y++) {
      for (let x = 0; x < width; x++) horizErr[x * top + y] = error[y * width + x];
    }
    const { costs, nextCol } = computeSeamCosts(horizErr, width, top);
    let startY = 0;
    for (let y = 1; y < top; y++) if (costs[y] < costs[startY]) startY = y;
    const seam = traceSeam(nextCol, width, top, 0, startY);
    for (let x = 0; x < width; x++) {
      for (let y = 0; y <= seam[x]; y++) keep[y * width + x] = 1;
    }
  }
  return keep;
}

/** Efros & Freeman (2001) image quilting with minimum-error boundary cuts. */
export function synthesizeImageQuilting(
  source: RgbaImage,
  options: { seed: number; outputSize?: number; patchSize?: number; overlap?: number; tolerance?: number },
): RgbaImage {
  const outputSize = options.outputSize ?? 128;
  const patchSize = options.patchSize ?? 16;
  const overlap = options.overlap ?? 4;
  const tolerance = options.tolerance ?? 0.1;
  validateSource(source, patchSize);
  const rng = createSeededRng(options.seed);
  const srcRgb = toFloatRgb(source);
  const maxPy = source.height - patchSize + 1;
  const maxPx = source.width - patchSize + 1;
  const numPatches = maxPy * maxPx;

  const outRgb = new Float32Array(outputSize * outputSize * 3);
  const outRgba = new Uint8ClampedArray(outputSize * outputSize * 4);
  for (let i = 3; i < outRgba.length; i += 4) outRgba[i] = 255;

  const errors = new Float32Array(numPatches);
  const stride = patchSize - overlap;

  for (let y = 0; y < outputSize; y += stride) {
    for (let x = 0; x < outputSize; x += stride) {
      const h = Math.min(patchSize, outputSize - y);
      const w = Math.min(patchSize, outputSize - x);
      const top = y > 0 ? Math.min(overlap, h) : 0;
      const left = x > 0 ? Math.min(overlap, w) : 0;

      let chosenPatch = 0;
      if (top === 0 && left === 0) {
        chosenPatch = randInt(rng, numPatches);
      } else {
        let minErr = Number.POSITIVE_INFINITY;
        let idx = 0;
        for (let py = 0; py < maxPy; py++) {
          for (let px = 0; px < maxPx; px++, idx++) {
            let err = 0;
            for (let dy = 0; dy < h; dy++) {
              const inTop = dy < top;
              const oRow = (y + dy) * outputSize;
              const sRow = (py + dy) * source.width;
              const xLimit = inTop ? w : left;
              for (let dx = 0; dx < xLimit; dx++) {
                const oIdx = (oRow + x + dx) * 3;
                const sIdx = (sRow + px + dx) * 3;
                const dr = srcRgb[sIdx] - outRgb[oIdx];
                const dg = srcRgb[sIdx + 1] - outRgb[oIdx + 1];
                const db = srcRgb[sIdx + 2] - outRgb[oIdx + 2];
                err += dr * dr + dg * dg + db * db;
              }
            }
            errors[idx] = err;
            if (err < minErr) minErr = err;
          }
        }
        const threshold = minErr * (1 + tolerance) + 1e-12;
        const candidates: number[] = [];
        for (let i = 0; i < numPatches; i++) {
          if (errors[i] <= threshold) candidates.push(i);
        }
        chosenPatch = candidates[randInt(rng, candidates.length)];
      }

      const py = Math.floor(chosenPatch / maxPx);
      const px = chosenPatch % maxPx;
      const seamError = new Float64Array(h * w);
      for (let dy = 0; dy < h; dy++) {
        const oRow = (y + dy) * outputSize;
        const sRow = (py + dy) * source.width;
        for (let dx = 0; dx < w; dx++) {
          const oIdx = (oRow + x + dx) * 3;
          const sIdx = (sRow + px + dx) * 3;
          const dr = srcRgb[sIdx] - outRgb[oIdx];
          const dg = srcRgb[sIdx + 1] - outRgb[oIdx + 1];
          const db = srcRgb[sIdx + 2] - outRgb[oIdx + 2];
          seamError[dy * w + dx] = dr * dr + dg * dg + db * db;
        }
      }
      const keep = overlapKeepMask(seamError, h, w, top, left);
      for (let dy = 0; dy < h; dy++) {
        const oRow = (y + dy) * outputSize;
        const sRow = (py + dy) * source.width;
        for (let dx = 0; dx < w; dx++) {
          if (keep[dy * w + dx]) continue;
          const oIdx = (oRow + x + dx) * 3;
          const sIdx = (sRow + px + dx) * 3;
          outRgb[oIdx] = srcRgb[sIdx];
          outRgb[oIdx + 1] = srcRgb[sIdx + 1];
          outRgb[oIdx + 2] = srcRgb[sIdx + 2];
          const oRgba = (oRow + x + dx) * 4;
          const sRgba = (sRow + px + dx) * 4;
          outRgba[oRgba] = source.data[sRgba];
          outRgba[oRgba + 1] = source.data[sRgba + 1];
          outRgba[oRgba + 2] = source.data[sRgba + 2];
          outRgba[oRgba + 3] = 255;
        }
      }
    }
  }

  return { width: outputSize, height: outputSize, data: outRgba };
}

/** Efros & Leung (1999) Gaussian-weighted pixel neighborhood synthesis. */
export function synthesizeEfrosLeung(
  source: RgbaImage,
  options: { seed: number; outputSize?: number; neighborhood?: number; tolerance?: number },
): RgbaImage {
  const outputSize = options.outputSize ?? 128;
  const neighborhood = options.neighborhood ?? 7;
  const tolerance = options.tolerance ?? 0.1;
  const radius = Math.floor(neighborhood / 2);
  validateSource(source, neighborhood);
  const rng = createSeededRng(options.seed);
  const srcRgb = toFloatRgb(source);

  const sigma = neighborhood / 6.4;
  const gaussian = new Float32Array(neighborhood * neighborhood);
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      gaussian[(dy + radius) * neighborhood + (dx + radius)] = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
    }
  }

  const maxPy = source.height - neighborhood + 1;
  const maxPx = source.width - neighborhood + 1;
  const numPatches = maxPy * maxPx;

  const outRgb = new Float32Array(outputSize * outputSize * 3);
  const outRgba = new Uint8ClampedArray(outputSize * outputSize * 4);
  for (let i = 3; i < outRgba.length; i += 4) outRgba[i] = 255;
  const filled = new Uint8Array(outputSize * outputSize);
  let filledCount = 0;

  const sy = randInt(rng, source.height - 2);
  const sx = randInt(rng, source.width - 2);
  const mid = Math.floor(outputSize / 2) - 1;
  for (let dy = 0; dy < 3; dy++) {
    for (let dx = 0; dx < 3; dx++) {
      const oy = mid + dy;
      const ox = mid + dx;
      const oPix = oy * outputSize + ox;
      const sPix = (sy + dy) * source.width + (sx + dx);
      outRgb[oPix * 3] = srcRgb[sPix * 3];
      outRgb[oPix * 3 + 1] = srcRgb[sPix * 3 + 1];
      outRgb[oPix * 3 + 2] = srcRgb[sPix * 3 + 2];
      outRgba[oPix * 4] = source.data[sPix * 4];
      outRgba[oPix * 4 + 1] = source.data[sPix * 4 + 1];
      outRgba[oPix * 4 + 2] = source.data[sPix * 4 + 2];
      filled[oPix] = 1;
      filledCount += 1;
    }
  }

  const errors = new Float32Array(numPatches);
  const maskOffsetsDy = new Int32Array(neighborhood * neighborhood);
  const maskOffsetsDx = new Int32Array(neighborhood * neighborhood);
  const maskWeights = new Float32Array(neighborhood * neighborhood);
  const templateR = new Float32Array(neighborhood * neighborhood);
  const templateG = new Float32Array(neighborhood * neighborhood);
  const templateB = new Float32Array(neighborhood * neighborhood);

  let maxError = 0.3;
  const totalPixels = outputSize * outputSize;

  while (filledCount < totalPixels) {
    const frontier: Array<{ y: number; x: number; neighbors: number; order: number }> = [];
    for (let y = 0; y < outputSize; y++) {
      for (let x = 0; x < outputSize; x++) {
        if (filled[y * outputSize + x]) continue;
        let adjacent = false;
        for (let dy = -1; dy <= 1 && !adjacent; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= outputSize) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < outputSize && filled[ny * outputSize + nx]) {
              adjacent = true;
              break;
            }
          }
        }
        if (!adjacent) continue;
        let neighbors = 0;
        for (let dy = -radius; dy <= radius; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= outputSize) continue;
          for (let dx = -radius; dx <= radius; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < outputSize && filled[ny * outputSize + nx]) neighbors += 1;
          }
        }
        frontier.push({ y, x, neighbors, order: rng() });
      }
    }

    frontier.sort((a, b) => (b.neighbors - a.neighbors) || (a.order - b.order));
    let progress = false;

    for (const { y, x } of frontier) {
      let activeCount = 0;
      let weightSum = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= outputSize) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= outputSize) continue;
          const pix = ny * outputSize + nx;
          if (!filled[pix]) continue;
          const w = gaussian[(dy + radius) * neighborhood + (dx + radius)];
          maskOffsetsDy[activeCount] = dy + radius;
          maskOffsetsDx[activeCount] = dx + radius;
          maskWeights[activeCount] = w;
          templateR[activeCount] = outRgb[pix * 3];
          templateG[activeCount] = outRgb[pix * 3 + 1];
          templateB[activeCount] = outRgb[pix * 3 + 2];
          weightSum += w;
          activeCount += 1;
        }
      }
      const denom = weightSum * 3;
      let minErr = Number.POSITIVE_INFINITY;
      let pIdx = 0;
      for (let py = 0; py < maxPy; py++) {
        for (let px = 0; px < maxPx; px++, pIdx++) {
          let sum = 0;
          for (let k = 0; k < activeCount; k++) {
            const sPix = (py + maskOffsetsDy[k]) * source.width + (px + maskOffsetsDx[k]);
            const dr = srcRgb[sPix * 3] - templateR[k];
            const dg = srcRgb[sPix * 3 + 1] - templateG[k];
            const db = srcRgb[sPix * 3 + 2] - templateB[k];
            sum += (dr * dr + dg * dg + db * db) * maskWeights[k];
          }
          const err = sum / denom;
          errors[pIdx] = err;
          if (err < minErr) minErr = err;
        }
      }

      const threshold = minErr * (1 + tolerance) + 1e-12;
      const choices: number[] = [];
      for (let i = 0; i < numPatches; i++) {
        if (errors[i] <= threshold) choices.push(i);
      }
      const chosen = choices[randInt(rng, choices.length)];
      if (errors[chosen] <= maxError) {
        const cy = Math.floor(chosen / maxPx) + radius;
        const cx = (chosen % maxPx) + radius;
        const sPix = cy * source.width + cx;
        const oPix = y * outputSize + x;
        outRgb[oPix * 3] = srcRgb[sPix * 3];
        outRgb[oPix * 3 + 1] = srcRgb[sPix * 3 + 1];
        outRgb[oPix * 3 + 2] = srcRgb[sPix * 3 + 2];
        outRgba[oPix * 4] = source.data[sPix * 4];
        outRgba[oPix * 4 + 1] = source.data[sPix * 4 + 1];
        outRgba[oPix * 4 + 2] = source.data[sPix * 4 + 2];
        filled[oPix] = 1;
        filledCount += 1;
        progress = true;
      }
    }

    if (!progress) maxError *= 1.1;
  }

  return { width: outputSize, height: outputSize, data: outRgba };
}
