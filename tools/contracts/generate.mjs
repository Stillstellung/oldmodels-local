import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { compileFromFile } from 'json-schema-to-typescript';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = path.join(root, 'contracts');
const target = path.join(root, 'packages/contracts/generated');
const check = process.argv.includes('--check');
const names = (await readdir(source)).filter(name => name.endsWith('.schema.json')).sort();
if (!check) await mkdir(target, { recursive: true });
for (const name of names) {
  const output = await compileFromFile(path.join(source, name), {
    bannerComment: '/* Generated from contracts/*.schema.json. Do not edit. */',
    additionalProperties: false,
    unreachableDefinitions: true,
    maxItems: -1,
  });
  const destination = path.join(target, name.replace('.schema.json', '.d.ts'));
  if (check) {
    const actual = await readFile(destination, 'utf8').catch(() => '');
    if (actual !== output) throw new Error(`Generated types stale: ${path.relative(root, destination)}. Run npm run contracts:generate.`);
  } else await writeFile(destination, output);
}
console.log(`${check ? 'Checked' : 'Generated'} ${names.length} TypeScript declaration files.`);
