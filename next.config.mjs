import { fileURLToPath } from 'node:url';
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '';
if (!['', '/testing', '/sandbox'].includes(basePath)) throw new Error('NEXT_PUBLIC_BASE_PATH must be empty, /testing or /sandbox.');
export default {
  basePath, distDir: process.env.OLD_MODELS_NEXT_DIST_DIR ?? '.next', poweredByHeader: false, turbopack: { root: fileURLToPath(new URL('.', import.meta.url)) } };
