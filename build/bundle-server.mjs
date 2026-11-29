// Bundles the server into one ES module, so the production image starts with plain node instead of
// compiling TypeScript at start-up, and loads one file instead of hundreds (the Anthropic SDK alone
// is hundreds of small modules; loading them one by one was most of a ~30 s cold start).
// Only mysql2 and ws stay external (ws has optional native add-ons). Run: npm run build:server
import { build } from 'esbuild';

await build({
  entryPoints: ['packages/server/src/main.ts'],
  outfile: 'dist-server/main.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: ['mysql2', 'mysql2/*', 'ws', 'bufferutil', 'utf-8-validate'],
  // Some bundled code uses require(); give the ES module a require of its own.
  banner: { js: "import { createRequire as __rdiCreateRequire } from 'node:module'; const require = __rdiCreateRequire(import.meta.url);" },
  logLevel: 'info',
});
