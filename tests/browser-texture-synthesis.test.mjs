import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSeamCosts,
  synthesizeEfrosLeung,
  synthesizeImageQuilting,
} from '../web/features/texture/local-synthesis.ts';

function checkerTexture(size = 32) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const cell = ((Math.floor(x / 4) + Math.floor(y / 4)) % 2) === 0;
      data[idx] = cell ? 220 : 40;
      data[idx + 1] = cell ? 180 : 90;
      data[idx + 2] = cell ? 60 : 200;
      data[idx + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

test('minimum-error seam DP chooses the lowest cumulative path with deterministic left tie-breaking', () => {
  // 3 rows x 3 cols: cheapest path is col 1 (0) -> col 2 (0) -> col 2 (0) = total 0.
  const error = new Float64Array([
    5, 0, 5,
    5, 5, 0,
    5, 5, 0,
  ]);
  const { costs, nextCol } = computeSeamCosts(error, 3, 3);
  assert.equal(costs[1], 0);
  assert.equal(nextCol[1], 2);
  assert.equal(nextCol[3 + 2], 2);
});

test('browser Image Quilting is deterministic per seed and produces valid 128x128 RGBA output', () => {
  const source = checkerTexture(32);
  const first = synthesizeImageQuilting(source, { seed: 42, outputSize: 128 });
  const second = synthesizeImageQuilting(source, { seed: 42, outputSize: 128 });
  const other = synthesizeImageQuilting(source, { seed: 99, outputSize: 128 });
  assert.equal(first.width, 128);
  assert.equal(first.height, 128);
  assert.equal(first.data.length, 128 * 128 * 4);
  assert.deepEqual(first.data, second.data);
  assert.notDeepEqual(first.data, other.data);
  for (let i = 3; i < first.data.length; i += 4) assert.equal(first.data[i], 255);
});

test('browser Efros-Leung is deterministic per seed and produces valid bounded output', () => {
  const source = checkerTexture(20);
  const first = synthesizeEfrosLeung(source, { seed: 42, outputSize: 24 });
  const second = synthesizeEfrosLeung(source, { seed: 42, outputSize: 24 });
  const other = synthesizeEfrosLeung(source, { seed: 7, outputSize: 24 });
  assert.equal(first.width, 24);
  assert.equal(first.height, 24);
  assert.equal(first.data.length, 24 * 24 * 4);
  assert.deepEqual(first.data, second.data);
  assert.notDeepEqual(first.data, other.data);
});

test('browser texture synthesis rejects undersized sources', () => {
  const tiny = checkerTexture(8);
  assert.throws(() => synthesizeImageQuilting(tiny, { seed: 1 }), RangeError);
  assert.throws(() => synthesizeEfrosLeung(checkerTexture(4), { seed: 1 }), RangeError);
});
