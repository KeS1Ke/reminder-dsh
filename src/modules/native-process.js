import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HELPER_BINARY_NAME, ensureHelperBinary, resolveHelperBinary } from '../native-helper.js'

/** Resolve an existing helper path synchronously, use an injected launcher stub in tests, or download on demand. */
export function resolveLaunchTarget(launch, helper) {
  const resolved = (helper?.resolve ?? resolveHelperBinary)()
  if (resolved) return { exe: resolved }
  if (!helper?.ensure && launch !== spawn) return { exe: HELPER_BINARY_NAME }
  return { promise: (helper?.ensure ?? ensureHelperBinary)() }
}

export function normalizeHelperSpawnError(error, role, exe) {
  if (error?.code !== 'ENOENT') return error
  return new Error(`找不到 Windows ${role} (${exe})，请重新安装插件或设置 DSH_REMINDER_HELPER_PATH。`)
}

export function captureStderr(stream, limit = 2048) {
  let stderr = ''
  stream?.setEncoding?.('utf8')
  stream?.on?.('data', chunk => { stderr = (stderr + chunk).slice(-limit) })
  return () => stderr.trim()
}

export function writeJsonLine(child, message) {
  const stdin = child?.stdin
  if (!stdin?.writable) return false
  try {
    stdin.write(JSON.stringify(message) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * One stable identity per DSH installation/profile. The helper derives its
 * AUMID/CLSID suffix from REMINDER_DSH_INSTANCE_ID so concurrent DSH
 * instances do not fight over one COM activator; route tokens carry it as a
 * prefix. The default is derived (not random) from the install location,
 * working directory and any DSH home/profile markers, so restarting the
 * same profile reuses the same AUMID/CLSID/shortcut instead of accumulating
 * new registry entries on every launch. Two backends sharing install dir,
 * cwd and profile markers would still collide; operators can pin distinct
 * values via REMINDER_DSH_INSTANCE_ID (32 hex chars pass through, anything
 * else is hashed so the wire format stays <32hex>:<32hex>).
 */
let instanceId
export function getInstanceId(env = process.env) {
  if (env === process.env && instanceId) return instanceId
  const provided = env?.REMINDER_DSH_INSTANCE_ID?.trim()
  let id
  if (provided && /^[a-f0-9]{32}$/i.test(provided)) id = provided.toLowerCase()
  else if (provided) id = createHash('sha256').update(provided).digest('hex').slice(0, 32)
  else {
    const seed = [
      dirname(fileURLToPath(import.meta.url)),
      process.cwd(),
      env?.DSH_HOME ?? '', env?.DSH_PROFILE ?? '', env?.DSH_PROFILE_DIR ?? '',
      env?.USERPROFILE ?? env?.HOME ?? '',
    ].join('\n').toLowerCase()
    id = createHash('sha256').update(seed).digest('hex').slice(0, 32)
  }
  if (env === process.env) instanceId = id
  return id
}

// The helper needs only the Windows shell/profile locations. Everything else
// (API keys, tokens, Electron flags such as ELECTRON_RUN_AS_NODE) stays out
// of the child process environment.
const helperEnvKeys = [
  'SystemRoot', 'SystemDrive', 'windir', 'LOCALAPPDATA', 'APPDATA',
  'TEMP', 'TMP', 'PATH', 'PATHEXT', 'USERPROFILE', 'HOME',
  'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)',
  'CommonProgramFiles', 'CommonProgramFiles(x86)', 'COMSPEC', 'OS',
  'PROCESSOR_ARCHITECTURE', 'USERNAME', 'COMPUTERNAME', 'USERDOMAIN',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_IDENTIFIER',
]

export function helperEnv(env = process.env) {
  const result = {}
  // Windows env names are case-insensitive and Node may surface both
  // PATH and Path; emit each whitelisted name once (first spelling wins).
  const seen = new Set()
  const byLower = new Map()
  for (const key of Object.keys(env ?? {})) {
    if (!byLower.has(key.toLowerCase())) byLower.set(key.toLowerCase(), key)
  }
  for (const key of helperEnvKeys) {
    const actual = byLower.get(key.toLowerCase())
    if (!actual || seen.has(key.toLowerCase())) continue
    seen.add(key.toLowerCase())
    if (typeof env[actual] === 'string' && env[actual] !== '') result[key] = env[actual]
  }
  result.REMINDER_DSH_INSTANCE_ID = getInstanceId(env)
  return result
}
