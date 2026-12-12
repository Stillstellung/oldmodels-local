import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validate, checkRunRequest, checkWorkerEvent } from '../packages/contracts/validate.mjs';

const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url)));

test('unknown fields cannot smuggle model URLs or owner IDs into submission', () => {
  for (const field of ['model_url', 'principal_id', 'output_path']) {
    assert.equal(validate('request', { ...fixture('requests/sd'), [field]: 'injected' }).valid, false);
  }
});
test('prompt limits count unicode code points and reject empty/whitespace input', () => {
  const request = fixture('requests/sd');
  for (const prompt of ['', '   ', 'x'.repeat(501), '😀'.repeat(501)]) assert.equal(validate('request', { ...request, input: { kind: 'text', prompt } }).valid, false);
  assert.equal(validate('request', { ...request, input: { kind: 'text', prompt: '😀'.repeat(500) } }).valid, true);
});
test('DeepDream selects a registry image and cannot accept arbitrary uploads or URLs', () => {
  const request = fixture('requests/deepdream'), model = fixture('models/deepdream');
  assert.equal(checkRunRequest(request, model).valid, true);
  assert.equal(checkRunRequest({ ...request, input: { kind: 'image', source_image_id: 'not-approved' } }, model).valid, false);
  assert.equal(validate('request', { ...request, input: { kind: 'image', url: 'https://attacker.invalid' } }).valid, false);
  assert.equal(validate('request', { ...request, input: { kind: 'text', prompt: 'silently transformed' } }).valid, false);
});
test('a request must match the enabled registry accession and runtime', () => {
  const request = fixture('requests/sd'), model = fixture('models/sd-1-4');
  assert.deepEqual(checkRunRequest(request, model), { valid: true });
  assert.equal(checkRunRequest({ ...request, runtime_id: 'unregistered' }, model).valid, false);
  assert.equal(checkRunRequest(request, fixture('models/offline')).code, 'model_unavailable');
  assert.equal(checkRunRequest({ ...request, parameters: fixture('models/dalle-mini').presets[0].parameters }, model).valid, false);
});
test('unreviewed states cannot publish final images or recipes', () => {
  for (const status of ['validating', 'queued', 'starting', 'running', 'reviewing', 'failed', 'cancelled', 'expired', 'rejected']) {
    const run = fixture(`runs/${status}`), succeeded = fixture('runs/succeeded');
    assert.equal(validate('run', { ...run, artifacts: succeeded.artifacts }).valid, false);
    assert.equal(validate('run', { ...run, recipe: succeeded.recipe }).valid, false);
  }
});
test('worker result requires the matching attempt, lease and private object prefix', () => {
  const job = fixture('workers/job'), event = fixture('workers/completed');
  assert.equal(checkWorkerEvent(event, job), true);
  for (const key of ['run_id', 'attempt_id', 'lease_token']) assert.equal(checkWorkerEvent({ ...event, [key]: 'wrong' }, job), false);
  assert.equal(checkWorkerEvent({ ...event, outputs: [{ ...event.outputs[0], object_key: 'runs/another/attempts/another/image.png' }] }, job), false);
  assert.equal(checkWorkerEvent({ ...event, outputs: [{ ...event.outputs[0], width: 1024 }] }, job), false);
});
test('progress cannot exceed real work and manifest paths cannot escape the root', () => {
  const job = fixture('workers/job'), event = fixture('workers/heartbeat');
  assert.equal(checkWorkerEvent({ ...event, progress: { completed: 51, total: 50, unit: 'steps' } }, job), false);
  const manifest = fixture('accessions/synthetic');
  for (const relative_path of ['/etc/passwd', '../outside', 'safe/../../outside', 'safe\\outside']) {
    assert.equal(validate('accession', { ...manifest, artifacts: [{ ...manifest.artifacts[0], relative_path }] }).valid, false);
  }
});
