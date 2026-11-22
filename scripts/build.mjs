// Single-file ESM bundle: only node:* stays external.
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  minify: true,
  legalComments: 'none',
  external: ['node:*'],
  metafile: true,
  logLevel: 'info',
})

const out = result.metafile.outputs['dist/index.js']
console.log(`dist/index.js: ${(out.bytes / 1024).toFixed(1)} KB`)
