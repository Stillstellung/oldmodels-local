import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { decodeDigit, verifiedWeights } from '../web/features/draw/decoder.ts';

const bytes = await readFile(new URL('../public/models/draw-ericjang-2016/decoder.f32', import.meta.url));
const arrayBuffer = Uint8Array.from(bytes).buffer;

test('the DRAW browser decoder reproduces archival NumPy grayscale pixel hashes', async () => {
  const weights = await verifiedWeights(arrayBuffer);
  for (const [seed, expected] of [
    [0, 'c85b4f5e1832bea007968abb0a34332b5b7ce22ee70c073c7cda9fcb285d0130'],
    [42, 'da94608a57ec91dc68b1c666e126eb815c2357cc3e62781d8f42e6fabc67a9fa'],
    [43, 'e1646fc36d167e46e620c3c108c40ab25fcb4e879d19525b2ddc5f7382b9f111'],
    [4294967295, '6971053143a6d532647ccaf867244c5054651f83786fe55a704177ba436b6bd7'],
  ]) {
    assert.equal(createHash('sha256').update(decodeDigit(weights, seed)).digest('hex'), expected, String(seed));
  }
});

test('a same-size corrupted DRAW decoder is rejected before generation', async () => {
  const corrupt = arrayBuffer.slice(0);
  new Uint8Array(corrupt)[0] ^= 1;
  await assert.rejects(verifiedWeights(corrupt), /checksum/);
});
