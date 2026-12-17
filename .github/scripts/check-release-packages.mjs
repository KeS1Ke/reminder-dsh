#!/usr/bin/env node
// Release-package integrity checks for CI.
//
// Usage:
//   node .github/scripts/check-release-packages.mjs --main pack-main.json
//   node .github/scripts/check-release-packages.mjs --main pack-main.json --helper pack-helper.json
//   node .github/scripts/check-release-packages.mjs --main pack-main.json --helper pack-helper.json --tag v0.2.6
//
// The pack JSON files come from `npm pack --dry-run --json`. This script only
// reads package metadata and those listings; it never runs package code.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const option = name => {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const value = args[index + 1]
  return value && !value.startsWith('--') ? value : undefined
}

const failures = []
const check = (condition, message) => {
  if (!condition) failures.push(message)
}
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

const mainPkg = readJson(join(repoRoot, 'package.json'))
const helperPkg = readJson(join(repoRoot, 'packages', 'helper-win32-x64', 'package.json'))

// Version alignment: the postinstall download URL and the optional
// subpackage both key off the main package version, so drift breaks installs.
check(
  mainPkg.version === helperPkg.version,
  `version drift: main package is ${mainPkg.version}, helper subpackage is ${helperPkg.version}`,
)
const optionalSpec = mainPkg.optionalDependencies?.[helperPkg.name]
if (typeof optionalSpec !== 'string') {
  // Not yet declared: the helper subpackage must be published to npm first,
  // otherwise it has no lockfile entry and `npm ci` fails. Publish the
  // helper, then add it under optionalDependencies at the main version and
  // regenerate package-lock.json before releasing the main package.
  console.warn(`warning: ${helperPkg.name} is not declared under optionalDependencies yet; publish the helper subpackage first, then declare it and regenerate the lockfile before releasing the main package`)
}
if (typeof optionalSpec === 'string') {
  // Exact pin only: a range (^/~/>=) could install a helper built for a
  // different protocol version than the main package expects.
  check(
    optionalSpec === mainPkg.version,
    `optionalDependencies["${helperPkg.name}"] is "${optionalSpec}", expected the exact main version ${mainPkg.version}`,
  )
}

// Cargo crate + lockfile must agree with the npm version: the download URL
// and the helper's --version both key off it.
const cargoToml = readFileSync(join(repoRoot, 'native', 'Cargo.toml'), 'utf8')
const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml)?.[1]
check(
  cargoVersion === mainPkg.version,
  `version drift: main package is ${mainPkg.version}, native/Cargo.toml is ${cargoVersion}`,
)
const lock = readJson(join(repoRoot, 'package-lock.json'))
check(
  lock.version === mainPkg.version && lock.packages?.['']?.version === mainPkg.version,
  `package-lock.json is out of sync with package.json version ${mainPkg.version} (lock ${lock.version}, root entry ${lock.packages?.['']?.version})`,
)
if (typeof optionalSpec === 'string') {
  const locked = lock.packages?.[`node_modules/${helperPkg.name}`]?.version
  check(
    locked === mainPkg.version,
    `package-lock.json has no ${helperPkg.name}@${mainPkg.version} entry (found ${locked}); regenerate the lockfile`,
  )
}

// Helper subpackage metadata: npm must only install it on Windows x64, and
// the tarball must be limited to the binary plus docs/license.
check(
  JSON.stringify(helperPkg.os) === JSON.stringify(['win32']),
  `helper subpackage os must be ["win32"], got ${JSON.stringify(helperPkg.os)}`,
)
check(
  JSON.stringify(helperPkg.cpu) === JSON.stringify(['x64']),
  `helper subpackage cpu must be ["x64"], got ${JSON.stringify(helperPkg.cpu)}`,
)
for (const entry of ['bin', 'LICENSE', 'README.md']) {
  check(
    Array.isArray(helperPkg.files) && helperPkg.files.includes(entry),
    `helper subpackage files must include "${entry}"`,
  )
}

const packFiles = path => {
  const parsed = readJson(path)
  // Support npm <12 array output (`[{ files }]`), single object (`{ files }`),
  // and npm 12+ keyed map output (`{ "<pkg>": { files } }`).
  let entry
  if (Array.isArray(parsed)) {
    entry = parsed[0]
  } else if (parsed && Array.isArray(parsed.files)) {
    entry = parsed
  } else if (parsed && typeof parsed === 'object') {
    entry = Object.values(parsed).find(v => v && Array.isArray(v.files))
  }
  check(entry && Array.isArray(entry.files), `${path} is not npm pack --json output`)
  return new Set((entry?.files ?? []).map(file => file.path.replaceAll('\\', '/')))
}

const mainPack = option('--main')
check(Boolean(mainPack), 'missing --main <pack-main.json>')
if (mainPack) {
  const files = packFiles(mainPack)
  for (const required of [
    'package.json',
    'README.md',
    'README.zh-CN.md',
    'LICENSE',
    'lib/index.js',
    'lib/client.js',
    'src/index.js',
    'src/native-helper.js',
    'scripts/postinstall.js',
    'cordis.patch.yml',
    'example.patch.yml',
    'assets/ding.wav',
    'assets/deepseek-harness.png',
    'assets/deepseek-harness.ico',
  ]) {
    check(files.has(required), `main tarball is missing ${required}`)
  }
  // The main tarball must NOT bundle the helper binary: it arrives via
  // the optional subpackage or the verified postinstall download. A stray
  // bin/*.exe here means a local build leaked into the release.
  for (const file of files) {
    check(!file.startsWith('bin/'), `main tarball must not contain ${file}`)
  }
}

const helperPack = option('--helper')
if (helperPack) {
  const files = packFiles(helperPack)
  const expectedHelperFiles = new Set(['package.json', 'README.md', 'LICENSE', 'bin/dsh-reminder-helper.exe'])
  for (const required of expectedHelperFiles) {
    check(
      files.has(required),
      `helper tarball is missing ${required} (build native/Cargo.toml and copy the release binary into packages/helper-win32-x64/bin/ before packing or publishing)`,
    )
  }
  for (const actual of files) {
    check(
      expectedHelperFiles.has(actual),
      `helper tarball contains unexpected file: ${actual}`,
    )
  }
}

const tag = option('--tag') ?? (process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined)
if (args.includes('--tag') || process.env.GITHUB_REF_TYPE === 'tag') {
  check(Boolean(tag), 'missing release tag')
  check(optionalSpec === mainPkg.version, 'release requires a matching optional helper dependency')
}
if (tag) {
  check(
    tag === `v${mainPkg.version}`,
    `release tag ${tag} does not match package version v${mainPkg.version}`,
  )
}

if (failures.length) {
  for (const failure of failures) console.error(`::error::${failure}`)
  process.exit(1)
}
console.log(
  `Release package checks passed (version ${mainPkg.version}${helperPack ? ', helper tarball verified' : ''}${tag ? `, tag ${tag}` : ''}).`,
)
