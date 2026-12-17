import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { attachReminder } from '../src/reminder.js'
import { createToastReplies } from '../src/modules/popup/reply.js'
import { createSessionOpenRequests } from '../src/modules/popup/open.js'
import { soundDurationSeconds } from '../src/modules/popup/sound.js'
import { helperEnv } from '../src/modules/native-process.js'

test('agent/disposed aborts the session signal even after notify resolved immediately', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  let seenSignal
  // Taskbar-style notify: resolves as soon as the count is submitted.
  attachReminder(ctx, options => { seenSignal = options.signal }, () => {})
  const agent = { session: { header: {} } }
  ctx.emit('agent/status', { agent, status: 'running' })
  ctx.emit('session/event', agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  ctx.emit('agent/status', { agent, status: 'idle' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(seenSignal.aborted, false)
  ctx.emit('agent/disposed', { agent })
  assert.equal(seenSignal.aborted, true)
})

test('sync decision/reply failures are rejected in the ack; repeats are not re-acked', async t => {
  const replies = createToastReplies({ instanceId: 'a'.repeat(32) })
  t.after(() => replies.dispose())
  const [allow] = replies.registerDecisionPair([
    () => { throw new Error('stale approval') },
    () => {},
  ])
  const first = replies.accept(`${allow.argument}:decision`)
  assert.equal(first.accepted, false)
  assert.equal(await first.delivery, false)
  assert.equal(replies.accept(`${allow.argument}:decision`).accepted, false)

  const reply = replies.register(() => { throw new Error('session closed') })
  assert.equal(replies.accept(reply.argument, { reply: 'hi' }).accepted, false)

  // Bare token without the instance prefix is foreign when an instance is set.
  const ok = replies.register(() => {})
  const bare = ok.argument.split(':')[1]
  assert.equal(replies.accept(bare, { reply: 'hi' }).accepted, false)
  assert.equal(replies.accept(ok.argument, { reply: 'hi' }).accepted, true)
  // One-shot: second activation rejected.
  assert.equal(replies.accept(ok.argument, { reply: 'hi' }).accepted, false)
})

test('LRU eviction never tears a decision pair', async t => {
  const replies = createToastReplies({ maxRoutes: 3 })
  t.after(() => replies.dispose())
  const [allow, reject] = replies.registerDecisionPair([() => 'a', () => 'r'])
  replies.registerOpen(() => {})
  replies.registerOpen(() => {})
  replies.registerOpen(() => {})
  // The pair survives together or not at all.
  const allowOk = replies.accept(`${allow.argument}:decision`).accepted
  if (!allowOk) {
    assert.equal(replies.accept(`${reject.argument}:decision`).accepted, false)
  }
})

test('session-open over capacity signals busy instead of instant empty', async () => {
  const requests = createSessionOpenRequests({ timeoutMs: 50 })
  const pending = Array.from({ length: 64 }, () => requests.take())
  assert.deepEqual(await requests.take(), { busy: true })
  requests.dispose()
  await Promise.all(pending)
})

function wav({ format = 1, chunks }) {
  const parts = []
  for (const [id, body] of chunks) {
    const header = Buffer.alloc(8)
    header.write(id, 0, 'ascii')
    header.writeUInt32LE(body.length, 4)
    parts.push(header, body, ...(body.length % 2 ? [Buffer.alloc(1)] : []))
  }
  const riff = Buffer.alloc(12)
  riff.write('RIFF', 0, 'ascii')
  riff.write('WAVE', 8, 'ascii')
  return Buffer.concat([riff, ...parts])
}
function fmtChunk(format = 1) {
  const body = Buffer.alloc(16)
  body.writeUInt16LE(format, 0)
  body.writeUInt16LE(1, 2)
  body.writeUInt32LE(8000, 4)
  body.writeUInt32LE(16000, 8)
  body.writeUInt16LE(2, 12)
  body.writeUInt16LE(16, 14)
  return body
}

test('wav rejects duplicate chunks and non-PCM formats', () => {
  const oneSecond = Buffer.alloc(16000)
  assert.equal(soundDurationSeconds('a.wav', wav({ chunks: [['fmt ', fmtChunk()], ['data', oneSecond]] })), 1)
  // 10s data hidden behind a trailing 0.1s data chunk.
  assert.throws(() => soundDurationSeconds('a.wav', wav({
    chunks: [['fmt ', fmtChunk()], ['data', Buffer.alloc(160000)], ['data', Buffer.alloc(1600)]],
  })), /无法读取/)
  assert.throws(() => soundDurationSeconds('a.wav', wav({
    chunks: [['fmt ', fmtChunk()], ['fmt ', fmtChunk()], ['data', oneSecond]],
  })), /无法读取/)
  // ADPCM (format 2) byte count does not map to duration.
  assert.throws(() => soundDurationSeconds('a.wav', wav({
    chunks: [['fmt ', fmtChunk(2)], ['data', oneSecond]],
  })), /无法读取/)
})

test('helperEnv dedupes PATH/Path case-insensitively', () => {
  const env = helperEnv({ PATH: 'C:\\bin', Path: 'C:\\other', 'ProgramFiles(x86)': 'C:\\PF86', USERNAME: 'u' })
  assert.deepEqual(Object.keys(env).filter(k => k.toLowerCase() === 'path'), ['PATH'])
  assert.equal(env['ProgramFiles(x86)'], 'C:\\PF86')
  assert.equal(env.USERNAME, 'u')
})

test('reply and approval tokens are not interchangeable', t => {
  const routes = createToastReplies()
  t.after(() => routes.dispose())
  const calls = []
  const [allow, deny] = routes.registerDecisionPair([() => calls.push('allow'), () => calls.push('deny')])
  const reply = routes.register(text => calls.push(text))
  assert.equal(routes.accept(allow.argument, { reply: 'text' }).accepted, false)
  assert.equal(routes.accept(reply.argument + ':decision').accepted, false)
  assert.equal(routes.accept(deny.argument + ':decision').accepted, true)
  assert.equal(routes.accept(allow.argument + ':decision').accepted, false)
  assert.equal(routes.accept(reply.argument, { reply: 'ok' }).accepted, true)
  assert.deepEqual(calls, ['deny', 'ok'])
})
