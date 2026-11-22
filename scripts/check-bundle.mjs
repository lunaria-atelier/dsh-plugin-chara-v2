// Post-build assertions. Exit code 1 on any violation.
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const MAX_BYTES = 50 * 1024
const failures = []

const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
  failures.push(`package.json dependencies must be empty, found: ${Object.keys(pkg.dependencies).join(', ')}`)
}

const file = `${root}dist/index.js`
const code = readFileSync(file, 'utf8')
const size = statSync(file).size
if (size > MAX_BYTES) failures.push(`dist/index.js is ${size} bytes (> ${MAX_BYTES})`)

const specifiers = new Set()
const SPEC = `["']([\\w@./:-]+)["']`
for (const re of [
  new RegExp(`\\bfrom\\s*${SPEC}`, 'g'),
  new RegExp(`\\bimport\\s*${SPEC}`, 'g'),
  new RegExp(`\\bimport\\s*\\(\\s*${SPEC}\\s*\\)`, 'g'),
  new RegExp(`\\brequire\\s*\\(\\s*${SPEC}\\s*\\)`, 'g'),
]) {
  for (const m of code.matchAll(re)) specifiers.add(m[1])
}
const foreign = [...specifiers].filter((s) => !s.startsWith('node:'))
if (foreign.length) failures.push(`non node:* imports in bundle: ${foreign.join(', ')}`)

for (const [needle, why] of [
  [/\.node["']/, 'loads a .node native addon'],
  [/node-gyp/, 'references node-gyp'],
  [/\bfs\.watch\b|\bwatchFile\b|chokidar/, 'uses a file watcher'],
]) {
  if (needle.test(code)) failures.push(`bundle ${why}`)
}

if (failures.length) {
  console.error('check-bundle FAILED:\n - ' + failures.join('\n - '))
  process.exit(1)
}
console.log(`check-bundle OK: ${(size / 1024).toFixed(1)} KB, imports = [${[...specifiers].sort().join(', ')}]`)
