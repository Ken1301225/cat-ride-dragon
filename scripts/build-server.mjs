import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const cjsShimBanner =
  "import { createRequire as __crdCreateRequire } from 'node:module'; const require = __crdCreateRequire(import.meta.url);";

await build({
  entryPoints: [path.join(rootDir, 'src/server/index.ts')],
  outfile: path.join(rootDir, 'dist/server.mjs'),
  bundle: true,
  minify: true,
  treeShaking: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  banner: { js: cjsShimBanner },
});

console.log('Built dist/server.mjs');
