import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

const maxSoundSeconds = 5
export const maxSoundBytes = 2 * 1024 * 1024
const fileNames = ['notification-sound.wav', 'notification-sound.mp3']

// Only the two current user sound files need cached validation.
const validated = new Map()

/** Per-user plugin data. This is not a Windows system sound folder. */
export function soundDirectory() {
  return join(process.env.LOCALAPPDATA || homedir(), 'KeS1Ke', 'reminder-dsh')
}

/**
 * The custom sound that is safe to play: a regular file within the size cap
 * whose header parses to at most five seconds. Anything else (a directory,
 * a truncated or forged file) is ignored so playback falls back to the
 * default ding instead of going silent. Newest valid file wins, so a stale
 * alternate-extension file left behind cannot shadow the latest upload.
 */
export function customSoundPath(dir = soundDirectory()) {
  let best
  for (const name of fileNames) {
    const file = join(dir, name)
    try {
      const stat = statSync(file, { bigint: true })
      if (!stat.isFile() || stat.size === 0n || stat.size > maxSoundBytes) continue
      const key = [file, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
      let entry = validated.get(name)
      if (entry?.key !== key) {
        const seconds = soundDurationSeconds(name, readFileSync(file))
        entry = { key, valid: seconds > 0 && seconds <= maxSoundSeconds + 0.05 }
        validated.set(name, entry)
      }
      if (entry.valid && (!best || stat.mtimeNs > best.mtimeNs)) best = { file, mtimeNs: stat.mtimeNs }
    } catch { continue }
  }
  return best?.file
}

export function removeCustomSound(dir = soundDirectory()) {
  validated.clear()
  for (const name of fileNames) {
    try { rmSync(join(dir, name), { force: true }) }
    catch (error) { rethrowBusy(error) }
  }
}

function extension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name ?? ''))
  return match ? match[1].toLowerCase() : ''
}

function rethrowBusy(error) {
  if (error?.code === 'EBUSY' || error?.code === 'EPERM' || error?.code === 'EACCES') {
    throw new Error('音效文件正在使用，请稍后再试')
  }
  throw error
}

function wavSeconds(bytes) {
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('无法读取 wav 音效')
  }
  let offset = 12, fmt, dataSize = 0, seenData = false
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    if (size > bytes.length - start) throw new Error('无法读取 wav 音效')
    if (id === 'fmt ') {
      // Duplicate fmt/data chunks let a forged file hide a long clip
      // behind a short trailing chunk; reject them outright.
      if (fmt || size < 16) throw new Error('无法读取 wav 音效')
      fmt = {
        audioFormat: bytes.readUInt16LE(start),
        channels: bytes.readUInt16LE(start + 2),
        sampleRate: bytes.readUInt32LE(start + 4),
        bitsPerSample: bytes.readUInt16LE(start + 14),
      }
    } else if (id === 'data') {
      if (seenData) throw new Error('无法读取 wav 音效')
      seenData = true
      dataSize = size
    }
    offset = start + size + (size % 2)
    if (offset < start) break
  }
  // Duration comes from the sampling parameters, never the header byteRate,
  // which a forged file can inflate to hide a long clip.
  // Only uncompressed PCM / IEEE float: compressed formats (ADPCM, MP3-in-WAV)
  // would make the byte-count duration meaningless.
  if (!fmt || !dataSize || ![1, 3].includes(fmt.audioFormat) || !fmt.channels || fmt.channels > 32 || !fmt.sampleRate
    || ![8, 16, 24, 32].includes(fmt.bitsPerSample)) {
    throw new Error('无法读取 wav 音效')
  }
  const bytesPerSecond = fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8)
  return dataSize / bytesPerSecond
}

function id3End(bytes) {
  if (bytes.length < 10 || bytes.toString('ascii', 0, 3) !== 'ID3') return 0
  const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
  return Math.min(bytes.length, 10 + size)
}

function mp3Seconds(bytes) {
  const bitrateTable = {
    3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
    0: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
  }
  const sampleTable = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }
  let offset = id3End(bytes), frames = 0, seconds = 0
  while (offset + 4 <= bytes.length && frames < 20_000) {
    if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) { offset++; continue }
    const header = bytes.readUInt32BE(offset)
    const version = (header >> 19) & 3
    const layer = (header >> 17) & 3
    const bitrateIndex = (header >> 12) & 0xf
    const sampleIndex = (header >> 10) & 3
    const padding = (header >> 9) & 1
    const bitrate = bitrateTable[version]?.[bitrateIndex]
    const sampleRate = sampleTable[version]?.[sampleIndex]
    if (version === 1 || layer !== 1 || !bitrate || sampleRate === undefined) { offset++; continue }
    const samples = version === 3 ? 1152 : 576
    const frameLength = Math.floor((samples / 8) * bitrate * 1000 / sampleRate) + padding
    if (frameLength < 4 || offset + frameLength > bytes.length) { offset++; continue }
    seconds += samples / sampleRate
    frames++
    offset += frameLength
  }
  if (!frames) throw new Error('无法读取 mp3 音效')
  return seconds
}

/** Reject anything except a wav or mp3 that plays for at most five seconds. */
export function soundDurationSeconds(name, bytes) {
  const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const ext = extension(name)
  if (ext === 'wav') return wavSeconds(body)
  if (ext === 'mp3') return mp3Seconds(body)
  throw new Error('仅支持 wav 或 mp3')
}

export function saveCustomSound(name, bytes, dir = soundDirectory()) {
  const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (body.length === 0 || body.length > maxSoundBytes) throw new Error('音效文件过大或为空')
  const seconds = soundDurationSeconds(name, body)
  if (!(seconds > 0) || seconds > maxSoundSeconds + 0.05) throw new Error('音效不能超过 5 秒')
  const ext = extension(name)
  mkdirSync(dir, { recursive: true })
  const target = join(dir, `notification-sound.${ext}`)
  const temporary = `${target}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  try {
    writeFileSync(temporary, body, { flag: 'wx' })
    renameSync(temporary, target)
    validated.clear()
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch {}
    rethrowBusy(error)
  }
  // Only after the new sound is safely in place, drop the alternate
  // extension. A leftover that cannot be removed is harmless: the newest
  // valid file wins in customSoundPath.
  for (const fileName of fileNames) {
    const file = join(dir, fileName)
    if (file === target) continue
    try { rmSync(file, { force: true }) } catch {}
  }
  return target
}
