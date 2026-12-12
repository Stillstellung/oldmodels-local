import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifestPath = path.join(root, 'contracts/revision.json');
const digest = file => createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex');
function tree(directory) {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).filter(entry => entry.name !== '.DS_Store').flatMap(entry =>
    entry.isDirectory() ? tree(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
}
if (process.argv.includes('--write')) {
  const names = [...tree('contracts').filter(name => name !== 'contracts/revision.json'),
    ...tree('fixtures'), ...tree('packages/contracts'), ...tree('web/lib'), ...tree('web/testing'),
    'package.json', 'package-lock.json', 'tsconfig.json', 'next.config.mjs', '.nvmrc'].sort();
  const files = Object.fromEntries(names.map(name => [name, digest(name)]));
  const revision = {
    contract_version: '0.1.0',
    inputs_sha256: createHash('sha256').update(JSON.stringify(files)).digest('hex'), files,
  };
  writeFileSync(manifestPath, JSON.stringify(revision, null, 2) + '\n');
  console.log(`Frozen ${names.length} inputs for ${revision.contract_version}: ${revision.inputs_sha256}`);
} else {
  const revision = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const [file, expected] of Object.entries(revision.files)) {
    if (digest(file) !== expected) throw new Error(`Contract input changed: ${file}`);
  }
  const aggregate = createHash('sha256').update(JSON.stringify(revision.files)).digest('hex');
  if (aggregate !== revision.inputs_sha256) throw new Error('Revision manifest aggregate mismatch.');
  console.log(`Contract ${revision.contract_version}: ${Object.keys(revision.files).length} input hashes match.`);
}
