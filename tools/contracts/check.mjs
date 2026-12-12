import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { assertValid, validate } from '../../packages/contracts/validate.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const json = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const manifest = json('fixtures/index.json');
let count = 0;
for (const item of manifest.cases) {
  const result = validate(item.schema, json(item.path));
  if (result.valid !== item.valid) throw new Error(`Fixture expectation failed: ${item.path}\n${JSON.stringify(result.errors)}`);
  count++;
}
// Resolve every local OpenAPI/schema reference and pointer without network access.
const documents = new Map();
function read(file) {
  if (!documents.has(file)) {
    const text = readFileSync(file, 'utf8');
    documents.set(file, file.endsWith('.yaml') ? YAML.parse(text) : JSON.parse(text));
  }
  return documents.get(file);
}
const visited = new Set();
function scan(file) {
  if (visited.has(file)) return;
  visited.add(file);
  function walk(value) {
    if (!value || typeof value !== 'object') return;
    if (value.$ref) {
      if (/^https?:/.test(value.$ref)) throw new Error(`Use local references: ${value.$ref}`);
      const [relative, fragment] = value.$ref.split('#');
      const destination = relative ? path.resolve(path.dirname(file), relative) : file;
      let target = read(destination);
      for (const part of (fragment ?? '').split('/').slice(1)) target = target?.[part.replaceAll('~1', '/').replaceAll('~0', '~')];
      if (target === undefined) throw new Error(`Broken reference in ${file}: ${value.$ref}`);
      scan(destination);
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(walk);
      else walk(child);
    }
  }
  walk(read(file));
}
const apiPath = path.join(root, 'contracts/api.openapi.yaml');
scan(apiPath);
const api = read(apiPath);
if (api.openapi !== '3.1.1') throw new Error('Unexpected OpenAPI version');
for (const file of readdirSync(path.join(root, 'contracts')).filter(name => name.endsWith('.schema.json'))) scan(path.join(root, 'contracts', file));
const operations = new Set();
for (const [route, item] of Object.entries(api.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (!['get', 'post', 'delete'].includes(method)) continue;
    if (!operation.operationId || operations.has(operation.operationId)) throw new Error(`Duplicate/missing operation ID: ${route}`);
    operations.add(operation.operationId);
    if (!operation.responses || !Object.keys(operation.responses).length) throw new Error(`No responses: ${route}`);
    if (method === 'post' && ['/api/runs', '/api/comparisons'].includes(route) &&
        !operation.parameters?.some(p => p.$ref === '#/components/parameters/IdempotencyKey')) throw new Error(`Missing idempotency key: ${route}`);
  }
}
// Registry used by the app must never enable placeholder model artifacts.
for (const model of json('config/models.json')) {
  assertValid('model', model);
  if (model.availability === 'runnable') throw new Error('C0 registry cannot enable inference. Accession review is pending.');
}
console.log(`Validated ${count} fixture cases, ${operations.size} API operations, local references and disabled registry.`);
