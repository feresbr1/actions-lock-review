import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  legalComments: 'none',
  logLevel: 'info',
  // Some bundled CommonJS code calls require(); give ESM output a working one.
  banner: {
    js: "import { createRequire as __alrCreateRequire } from 'node:module'; const require = __alrCreateRequire(import.meta.url);",
  },
};

await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/index.js' });
await build({
  ...common,
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  banner: { js: '#!/usr/bin/env node\n' + common.banner.js },
});
