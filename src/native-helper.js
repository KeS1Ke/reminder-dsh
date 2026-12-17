import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
const require = createRequire(import.meta.url)

export const HELPER_BINARY_NAME = 'dsh-reminder-helper.exe'
export const HELPER_RELEASE_ASSET = 'dsh-reminder-helper-win32-x64.exe'
export const HELPER_SHA256_ASSET = `${HELPER_RELEASE_ASSET}.sha256`

// Hard caps so a hostile or broken download endpoint cannot exhaust memory.
export const maxHelperBytes = 32 * 1024 * 1024
export const maxSha256Bytes = 4096

let inflightDownload

export function getPackageVersion() {
  return packageJson.version
}

export function getHelperAssetUrls(version = getPackageVersion(), repo = 'KeS1Ke/reminder-dsh') {
  const base = `https://github.com/${repo}/releases/download/v${version}`
  return {
    binaryUrl: `${base}/${HELPER_RELEASE_ASSET}`,
    shaUrl: `${base}/${HELPER_SHA256_ASSET}`,
  }
}

export function parseSha256(text) {
  const match = String(text ?? '').trim().match(/^([a-fA-F0-9]{64})(?:\s|$)/)
  if (!match) {
    throw new Error('无效的 SHA-256 校验文件格式')
  }
  return match[1].toLowerCase()
}

export function verifySha256(data, expectedHex) {
  const expected = String(expectedHex ?? '').trim().toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('无效的预期 SHA-256 摘要')
  }
  const actual = createHash('sha256').update(data).digest('hex')
  if (actual !== expected) {
    throw new Error(`原生辅助程序 SHA-256 校验失败：期望 ${expected}，实际 ${actual}`)
  }
  return actual
}

export function getCachedHelperPath({ version = getPackageVersion(), env = process.env } = {}) {
  const cacheBase = env.LOCALAPPDATA
    ? join(env.LOCALAPPDATA, 'kesike-reminder-dsh')
    : join(homedir(), '.cache', 'kesike-reminder-dsh')
  return join(cacheBase, 'bin', version, HELPER_BINARY_NAME)
}

export function getLocalPackageHelperPath() {
  return join(repoRoot, 'bin', HELPER_BINARY_NAME)
}

/** Users can opt out of the network fetch entirely (postinstall and runtime). */
export function isHelperDownloadSkipped(env = process.env) {
  return env?.REMINDER_DSH_SKIP_HELPER_DOWNLOAD === '1'
    || env?.DSH_REMINDER_SKIP_POSTINSTALL === '1'
}

/**
 * Re-verify an on-disk helper against its `.sha256` sidecar when one exists
 * (downloads write one). Returns true when there is nothing to check or the
 * digest matches; false when the binary no longer matches its sidecar.
 */
export function verifyExistingHelper(candidate, {
  exists = existsSync,
  readFile = readFileSync,
  stat = statSync,
} = {}) {
  const sidecar = `${candidate}.sha256`
  if (!exists(sidecar)) return true
  try {
    if (stat(sidecar).size > maxSha256Bytes) return false
    const expected = parseSha256(readFile(sidecar, 'utf8'))
    if (stat(candidate).size > maxHelperBytes) return false
    verifySha256(readFile(candidate), expected)
    return true
  } catch {
    return false
  }
}

// Probe each file revision once, including binaries left over from older installs.
const versions = new Map()
function readHelperVersion(path) {
  const info = statSync(path, { bigint: true })
  const key = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  const cached = versions.get(path)
  if (cached?.key === key) return cached.version
  const output = execFileSync(path, ['--version'], {
    windowsHide: true, timeout: 3000, maxBuffer: 4096, encoding: 'utf8',
    env: { SystemRoot: process.env.SystemRoot, windir: process.env.windir },
  })
  const version = /^dsh-reminder-helper (\S+)$/.exec(output.trim())?.[1]
  versions.set(path, { key, version })
  return version
}

export function resolveHelperBinary({
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  exists = existsSync,
  version = getPackageVersion(),
  resolvePkg = id => require.resolve(id),
  verifyExisting = verifyExistingHelper,
  readVersion = readHelperVersion,
} = {}) {
  const override = env?.DSH_REMINDER_HELPER_PATH?.trim()
  if (override) {
    // An explicitly configured helper that fails its sidecar check is refused
    // rather than silently replaced by a download.
    if (exists(override) && !verifyExisting(override, { exists })) {
      throw new Error(`DSH_REMINDER_HELPER_PATH 指向的辅助程序未通过 SHA-256 复验：${override}`)
    }
    if (platform === 'win32' && (!exists(override) || readVersion(override) !== version)) {
      throw new Error(`DSH_REMINDER_HELPER_PATH 指定的辅助程序不存在或版本不匹配，需要 ${version}。`)
    }
    return override
  }
  if (platform !== 'win32' || arch !== 'x64') {
    return undefined
  }

  const candidates = [join(repoRoot, 'native', 'target', 'release', HELPER_BINARY_NAME)]
  try {
    const optionalPkgJson = resolvePkg('@kesike/reminder-dsh-win32-x64/package.json')
    candidates.push(join(dirname(optionalPkgJson), 'bin', HELPER_BINARY_NAME))
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' && error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error
  }
  candidates.push(
    join(repoRoot, 'packages', 'helper-win32-x64', 'bin', HELPER_BINARY_NAME),
    getLocalPackageHelperPath(),
    getCachedHelperPath({ version, env }),
  )
  if (env?.DSH_REMINDER_ALLOW_DEBUG_HELPER === '1') {
    candidates.push(join(repoRoot, 'native', 'target', 'debug', HELPER_BINARY_NAME))
  }
  for (const candidate of candidates) {
    // A candidate that fails re-verification is skipped so ensureHelperBinary
    // re-downloads a known-good copy instead of running a tampered binary.
    if (!exists(candidate) || !verifyExisting(candidate, { exists })) continue
    try {
      if (readVersion(candidate) === version) return candidate
    } catch (error) {
      process.emitWarning(`无法检查辅助程序版本 ${candidate} (${error.code ?? error.status})`)
    }
  }
  return undefined
}

/** Read a response body with a hard size cap, streaming when possible. */
export async function readBodyLimited(response, limit, url, tooLargeMessage) {
  const tooLarge = () => new Error(tooLargeMessage ?? `下载内容过大 (${url})`)
  const declared = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    throw tooLarge()
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        try { await reader.cancel() } catch {}
        throw tooLarge()
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, total)
  }
  // Fallback for non-streaming fetch implementations: cap after buffering.
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length > limit) throw tooLarge()
  return buffer
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs, limit) {
  const controller = new AbortController()
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`下载超时 (${url})`)
      controller.abort(error)
      reject(error)
    }, timeoutMs)
    timer.unref?.()
  })
  const run = (async () => {
    const response = await fetchImpl(url, { redirect: 'follow', signal: controller.signal })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} (${url})`)
    }
    return await readBodyLimited(response, limit, url)
  })()
  try {
    return await Promise.race([run, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export async function downloadHelperBinary({
  targetPath = getLocalPackageHelperPath(),
  version = getPackageVersion(),
  repo = 'KeS1Ke/reminder-dsh',
  fetchImpl = fetch,
  timeoutMs = 30_000,
  maxBytes = maxHelperBytes,
} = {}) {
  const { binaryUrl, shaUrl } = getHelperAssetUrls(version, repo)
  const shaText = (await fetchWithTimeout(fetchImpl, shaUrl, timeoutMs, maxSha256Bytes)).toString('utf8')
  const expectedSha = parseSha256(shaText)

  const buffer = await fetchWithTimeout(fetchImpl, binaryUrl, timeoutMs, maxBytes)
  verifySha256(buffer, expectedSha)

  mkdirSync(dirname(targetPath), { recursive: true })
  const suffix = `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const tempPath = `${targetPath}${suffix}`
  const tempShaPath = `${targetPath}.sha256${suffix}`
  try {
    writeFileSync(tempPath, buffer, { flag: 'wx' })
    writeFileSync(tempShaPath, `${expectedSha}  ${HELPER_BINARY_NAME}\n`, { flag: 'wx' })
    // Sidecar first: a crash in between leaves either no binary or a
    // digest mismatch against the old binary, both of which the next
    // resolve treats as "re-download" — never a trusted binary with no
    // sidecar to verify against.
    renameSync(tempShaPath, `${targetPath}.sha256`)
    renameSync(tempPath, targetPath)
  } catch (error) {
    try { rmSync(tempPath, { force: true }) } catch {}
    try { rmSync(tempShaPath, { force: true }) } catch {}
    throw error
  }
  return targetPath
}

const writableErrors = new Set(['EACCES', 'EPERM', 'EROFS', 'EBUSY'])

export async function ensureHelperBinary(options = {}) {
  const resolved = resolveHelperBinary(options)
  if (resolved) return resolved

  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  if (platform !== 'win32' || arch !== 'x64') {
    throw new Error(`DSH Windows 原生提醒辅助程序仅支持 win32-x64（当前为 ${platform}-${arch}）。`)
  }
  const env = options.env ?? process.env
  if (isHelperDownloadSkipped(env)) {
    throw new Error('已通过 REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1 禁用辅助程序下载，且未找到本地辅助程序；请安装 @kesike/reminder-dsh-win32-x64 或设置 DSH_REMINDER_HELPER_PATH。')
  }

  inflightDownload ??= (async () => {
    const version = options.version ?? getPackageVersion()
    const preferred = options.targetPath ?? getLocalPackageHelperPath()
    const download = options.downloadImpl ?? downloadHelperBinary
    try {
      return await download({ ...options, targetPath: preferred, version })
    } catch (error) {
      const fallback = getCachedHelperPath({ version, env })
      if (!writableErrors.has(error?.code) || fallback === preferred) throw error
      return await download({ ...options, targetPath: fallback, version })
    }
  })().finally(() => {
    inflightDownload = undefined
  })

  const path = await inflightDownload
  if ((options.readVersion ?? readHelperVersion)(path) !== (options.version ?? getPackageVersion())) {
    throw new Error('下载的辅助程序版本不匹配。')
  }
  return path
}
