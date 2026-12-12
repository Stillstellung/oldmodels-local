import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { decodeDigit, verifiedWeights } from '../web/features/vae/decoder.ts';

const bytes = await readFile(new URL('../public/models/vae-kingma-2014/decoder.f32', import.meta.url));
const arrayBuffer = Uint8Array.from(bytes).buffer;

test('the browser decoder reproduces archival NumPy grayscale pixel hashes', async () => {
  const weights = await verifiedWeights(arrayBuffer);
  for (const [seed, expected] of [
    [0, 'e5b27abecc55f6049d832d05b488112b7daa64277d76b1576b8411f81cd40338'],
    [42, '6549ab373aa2c89dbaec38b903677de37e1832dc2f3b1e33b871cedde0ffa4f3'],
    [43, '5cb55f3478b2618589bebfc0db4cf761baf0086131d2a7fa8b713c12588e0b75'],
    [4294967295, '1bd747f607bd12fae7739d2882743f4c09268647035d1652b8e971721b6c4f89'],
  ]) {
    assert.equal(createHash('sha256').update(decodeDigit(weights, seed)).digest('hex'), expected, String(seed));
  }
});

test('a same-size corrupted decoder is rejected before generation', async () => {
  const corrupt = arrayBuffer.slice(0);
  new Uint8Array(corrupt)[0] ^= 1;
  await assert.rejects(verifiedWeights(corrupt), /checksum/);
});
