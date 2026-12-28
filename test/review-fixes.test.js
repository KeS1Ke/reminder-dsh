import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { createWindowsToast } from '../src/modules/popup/toast.js'
import { createToastReplies } from '../src/modules/popup/reply.js'
import { createReminderQueue } from '../src/modules/popup/queue.js'
import { createSessionOpenRequests } from '../src/modules/popup/open.js'
import { attachApprovalNotifications } from '../src/modules/popup/approval.js'
import { excerpt, lowestReasoningEffort, summarizeCompletion, truncateText } from '../src/modules/popup/summary.js'
import { customSoundPath, saveCustomSound, soundDurationSeconds } from '../src/modules/popup/sound.js'
import { readLimitedBody } from '../src/modules/popup/index.js'
import { getPackageVersion } from '../src/native-helper.js'
import { getInstanceId, helperEnv } from '../src/modules/native-process.js'
import {
  downloadHelperBinary,
  ensureHelperBinary,
  resolveHelperBinary,
  verifyExistingHelper,
} from '../src/native-helper.js'

const config = { title: '标题', message: '正文' }
const flush = () => new Promise(resolve => setImmediate(resolve))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Fake toast host; `onShow(msg, reply)` decides each show-result. */
function fakeHost({ ready = { type: 'ready', protocolVersion: 1 }, onShow } = {}) {
  const hosts = []
  const launch = (exe, args, options) => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const host = { exe, args, options, stdin, stdout, commands: [], payloads: [], acks: [] }
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout, stderr, killed: false,
      kill() { this.killed = true; this.emit('close', 0) },
    })
    host.child = child
    hosts.push(host)
    let buffer = ''
    stdin.on('data', chunk => {
      buffer += chunk.toString('utf8')
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (!line) continue
        const msg = JSON.parse(line)
        host.commands.push(msg)
        if (msg.type === 'show') {
          host.payloads.push(msg)
          const reply = result => stdout.write(JSON.stringify({ type: 'show-result', id: msg.id, ...result }) + '\n')
          if (onShow) onShow(msg, reply, host)
          else reply({ ok: true })
        } else if (msg.type === 'ack') {
          host.acks.push(msg)
        }
      }
    })
    process.nextTick(() => stdout.write(JSON.stringify(ready) + '\n'))
    return child
  }
  return { hosts, launch }
}

test('a show that never answers times out, kills the host, and the next toast restarts it', async () => {
  let shows = 0
  const fake = fakeHost({
    onShow(msg, reply) {
      shows++
      if (shows > 1) reply({ ok: true }) // first show hangs forever
    },
  })
  const notifier = createWindowsToast(config, fake.launch, undefined, { showTimeoutMs: 30 })
  await assert.rejects(notifier.notify({ message: 'stuck' }), /发送超时/)
  assert.equal(fake.hosts[0].child.killed, true)
  await notifier.notify({ message: 'after' })
  assert.equal(fake.hosts.length, 2)
  assert.equal(fake.hosts[1].payloads[0].message, 'after')
  notifier.dispose()
})

test('disabling summaries redacts a prepared toast waiting for the host', async t => {
  const fake = fakeHost()
  const notifier = createWindowsToast(config, fake.launch)
  t.after(() => notifier.dispose())
  const controller = new AbortController()
  const pending = notifier.notify({ message: 'private', summarySignal: controller.signal })
  controller.abort()
  await pending
  assert.equal(fake.hosts[0].payloads[0].message, '')
})

test('approvals jump ahead of queued completions', async () => {
  let releaseFirst
  const gate = new Promise(resolve => { releaseFirst = resolve })
  const order = []
  const fake = fakeHost({
    onShow(msg, reply) {
      order.push(msg.message)
      if (order.length === 1) gate.then(() => reply({ ok: true }))
      else reply({ ok: true })
    },
  })
  const notifier = createWindowsToast(config, fake.launch)
  const first = notifier.notify({ message: 'first' })
  while (order.length < 1) await flush()
  const queued = notifier.notify({ message: 'queued-completion' })
  const approval = notifier.notify({ message: 'approval', onDecision() {} })
  await flush()
  releaseFirst()
  await Promise.all([first, queued, approval])
  assert.deepEqual(order, ['first', 'approval', 'queued-completion'])
  notifier.dispose()
})

test('ack is sent on receipt, before the reply follow-up finishes', async () => {
  const fake = fakeHost()
  const notifier = createWindowsToast(config, fake.launch)
  let releaseFollowup
  const followup = new Promise(resolve => { releaseFollowup = resolve })
  await notifier.notify({ onReply: () => followup })
  const replyArg = fake.hosts[0].payloads[0].reply
  // Route tokens carry the instance prefix.
  assert.match(replyArg, new RegExp(`^${getInstanceId()}:[a-f0-9]{32}$`))
  fake.hosts[0].stdout.write(JSON.stringify({
    type: 'activate', id: 5, argument: replyArg, input: { reply: '继续' },
  }) + '\n')
  while (fake.hosts[0].acks.length < 1) await flush()
  assert.deepEqual(fake.hosts[0].acks[0], { type: 'ack', id: 5, ok: true })
  releaseFollowup()
  await flush()
  notifier.dispose()
})

test('an approval show failure retries once on the next identity; sound fallback rides the payload', async () => {
  let shows = 0
  const fake = fakeHost({
    onShow(msg, reply) {
      shows++
      reply(shows === 1 ? { ok: false, error: 'identity registration failed' } : { ok: true })
    },
  })
  const notifier = createWindowsToast(config, fake.launch)
  await notifier.notify({ message: 'approval', onDecision() {} })
  assert.equal(fake.hosts[0].payloads.length, 2)
  assert.notEqual(fake.hosts[0].payloads[0].appId, fake.hosts[0].payloads[1].appId)
  notifier.dispose()

  // Sound playback failure is handled inside the helper: the fallback
  // travels in the same payload and no second show is sent.
  const fake2 = fakeHost()
  const notifier2 = createWindowsToast(config, fake2.launch)
  await notifier2.notify({ sound: 'C:\\custom.wav', fallbackSound: 'C:\\ding.wav' })
  assert.equal(fake2.hosts[0].payloads.length, 1)
  assert.equal(fake2.hosts[0].payloads[0].sound, 'C:\\custom.wav')
  assert.equal(fake2.hosts[0].payloads[0].fallbackSound, 'C:\\ding.wav')
  notifier2.dispose()
})

test('delayed native Send works without keyboard interception', async () => {
  const fake = fakeHost()
  const received = []
  const notifier = createWindowsToast(config, fake.launch)
  await notifier.notify({ onReply: text => received.push(text) })
  await sleep(60)
  const disarms = fake.hosts[0].commands.filter(c => c.type === 'reply-keys' && c.armed === false)
  assert.equal(disarms.length, 0)
  fake.hosts[0].stdout.write(JSON.stringify({
    type: 'activate', id: 9, argument: fake.hosts[0].payloads[0].reply, input: { reply: '还在' },
  }) + '\n')
  await flush()
  assert.deepEqual(received, ['还在'])
  notifier.dispose()
})

test('ready protocol negotiation warns on unknown versions but keeps working', async () => {
  const warnings = []
  const logger = { warn: message => warnings.push(message) }
  const legacy = fakeHost({ ready: { type: 'ready' } })
  const notifier = createWindowsToast(config, legacy.launch, undefined, { logger })
  await notifier.notify()
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /协议版本未知/)
  notifier.dispose()

  const current = fakeHost({ ready: { type: 'ready', protocolVersion: 1, version: getPackageVersion() } })
  const notifier2 = createWindowsToast(config, current.launch, undefined, { logger })
  await notifier2.notify()
  assert.equal(warnings.length, 1)
  notifier2.dispose()
})

test('the helper environment is whitelisted and carries the instance id', async () => {
  const env = helperEnv({
    SystemRoot: 'C:\\Windows', PATH: 'C:\\bin', SECRET_TOKEN: 'nope',
    ELECTRON_RUN_AS_NODE: '1', REMINDER_DSH_INSTANCE_ID: 'a'.repeat(32),
  })
  assert.equal(env.SystemRoot, 'C:\\Windows')
  assert.equal(env.SECRET_TOKEN, undefined)
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(env.REMINDER_DSH_INSTANCE_ID, 'a'.repeat(32))
  assert.match(getInstanceId(), /^[a-f0-9]{32}$/)
  assert.equal(getInstanceId(), getInstanceId())

  process.env.REMINDER_TEST_SECRET = 'nope'
  try {
    const fake = fakeHost()
    const notifier = createWindowsToast(config, fake.launch)
    await notifier.notify()
    assert.equal(fake.hosts[0].options.env.REMINDER_TEST_SECRET, undefined)
    assert.equal(fake.hosts[0].options.env.REMINDER_DSH_INSTANCE_ID, getInstanceId())
    notifier.dispose()
  } finally {
    delete process.env.REMINDER_TEST_SECRET
  }
})

test('toast title and body are length-capped without lone surrogates', async () => {
  const fake = fakeHost()
  const notifier = createWindowsToast(config, fake.launch)
  await notifier.notify({
    title: '🐳'.repeat(300),
    message: '正文\uD800' + 'x'.repeat(2000) + '\uDC00',
  })
  await notifier.notify({
    title: '  第一行\r\n第二行\n第三行  ',
    message: '正文',
  })
  const payload = fake.hosts[0].payloads[0]
  assert.equal(Array.from(payload.title).length, 200)
  assert.ok(Array.from(payload.message).length <= 1000)
  assert.equal(/[\uD800-\uDFFF]/.test(payload.message.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), false)
  assert.equal(fake.hosts[0].payloads[1].title, '第一行 第二行 第三行')
  notifier.dispose()

  assert.equal(excerpt('a\uD800b🐳🐳', 10), 'ab🐳🐳')
  assert.equal(truncateText('🐳🐳🐳', 2), '🐳🐳')
  assert.equal(truncateText('x\uDC00y', 10), 'xy')
})

test('routes are capped with LRU eviction and decision pairs release the sibling', async t => {
  const replies = createToastReplies({ maxRoutes: 3 })
  t.after(() => replies.dispose())
  const opened = []
  const routes = [1, 2, 3, 4].map(n => replies.registerOpen(() => opened.push(n)))
  assert.equal(await replies.dispatch(routes[0].argument), false)
  assert.equal(await replies.dispatch(routes[3].argument), true)
  assert.deepEqual(opened, [4])

  const pairReplies = createToastReplies({ instanceId: 'b'.repeat(32) })
  t.after(() => pairReplies.dispose())
  const decisions = []
  const [allow, reject] = pairReplies.registerDecisionPair([
    () => decisions.push('allowed'),
    () => decisions.push('rejected'),
  ])
  assert.match(allow.argument, new RegExp(`^${'b'.repeat(32)}:[a-f0-9]{32}$`))
  assert.equal(await pairReplies.dispatch(`${allow.argument}:decision`), true)
  // The sibling route was released by the decision.
  assert.equal(await pairReplies.dispatch(`${reject.argument}:decision`), false)
  assert.deepEqual(decisions, ['allowed'])
  // Another instance's prefix is not accepted.
  const foreign = `${'c'.repeat(32)}:${allow.argument.split(':')[1]}:decision`
  assert.equal(pairReplies.accept(foreign).accepted, false)
})

test('summary preparation concurrency is bounded', async () => {
  let active = 0, maximum = 0
  const releases = []
  const shown = []
  const queue = createReminderQueue({
    intervalSeconds: 0,
    prepare: options => new Promise(resolve => {
      active++
      maximum = Math.max(maximum, active)
      releases.push(() => { active--; resolve({ message: options.sessionId }) })
    }),
    show: async options => { shown.push(options.sessionId) },
  })
  const jobs = [1, 2, 3, 4, 5, 6].map(n => queue.enqueue({ sessionId: `s${n}` }))
  await flush()
  assert.equal(maximum, 3)
  while (releases.length) {
    releases.splice(0).forEach(release => release())
    await flush()
  }
  await Promise.all(jobs)
  assert.deepEqual(shown, ['s1', 's2', 's3', 's4', 's5', 's6'])
  queue.dispose()
})

test('clearing the queue keeps the minimum send interval', async () => {
  const shownAt = []
  const queue = createReminderQueue({
    intervalSeconds: 0.25,
    prepare: async () => ({}),
    show: async () => { shownAt.push(Date.now()) },
  })
  await queue.enqueue({ sessionId: 'first' })
  queue.setEnabled(false)
  queue.setEnabled(true)
  const second = queue.enqueue({ sessionId: 'second' })
  await flush()
  assert.equal(shownAt.length, 1)
  await second
  assert.equal(shownAt.length, 2)
  assert.ok(shownAt[1] - shownAt[0] >= 240)
  queue.dispose()
})

test('session-open pending jumps expire and repeat clicks dedupe', async t => {
  const requests = createSessionOpenRequests({ timeoutMs: 10, pendingTtlMs: 30 })
  t.after(() => requests.dispose())
  requests.request('session-a')
  const first = await requests.take()
  requests.request('session-a')
  const again = await requests.take()
  assert.equal(again.id, first.id)
  await sleep(50)
  assert.equal(await requests.take(), undefined)
})

test('approval notifications retry until the pending event appears, then warn if it never does', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const warnings = []
  ctx.logger.exporter({ export: msg => { if (msg.type === 'warn') warnings.push(String(msg.args[0])) } })
  const pendingRemoteEvents = new Map()
  const notifications = []
  ctx.provide('approval', { effectivePolicy: () => 'ask' })
  ctx.provide('typertGateway', { pendingRemoteEvents, settleRemoteEvent() {} })
  attachApprovalNotifications(ctx, options => notifications.push(options), { retryDelayMs: 5, retryAttempts: 20 })
  const agent = { session: { id: 's1' } }
  ctx.on('approval/request', request => {
    // The gateway event lands well after the approval event itself.
    setTimeout(() => pendingRemoteEvents.set('1', {
      id: '1', frame: { event: 'approval/request' },
      source: { request, context: { subject: request.agent } },
    }), 40)
    return new Promise(() => {})
  })
  void ctx.waterfall('approval/request', { agent, toolName: 'bash', reason: 'check' }, () => 'unavailable')
  await sleep(120)
  assert.equal(notifications.length, 1)

  const ctx2 = new Context()
  t.after(() => ctx2.fiber.dispose())
  const warnings2 = []
  ctx2.logger.exporter({ export: msg => { if (msg.type === 'warn') warnings2.push(String(msg.args[0])) } })
  ctx2.provide('approval', { effectivePolicy: () => 'ask' })
  ctx2.provide('typertGateway', { pendingRemoteEvents: new Map(), settleRemoteEvent() {} })
  attachApprovalNotifications(ctx2, () => {}, { retryDelayMs: 5, retryAttempts: 3 })
  ctx2.on('approval/request', () => new Promise(() => {}))
  void ctx2.waterfall('approval/request', { agent, toolName: 'bash' }, () => 'unavailable')
  await sleep(80)
  assert.ok(warnings2.some(message => message.includes('pending event')))
})

test('helper downloads enforce streaming size caps and write a sidecar', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-helper-cap-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sample = Buffer.from('MZ-dummy-helper-binary')
  const digest = createHash('sha256').update(sample).digest('hex')

  const dest = join(dir, 'dsh-reminder-helper.exe')
  await downloadHelperBinary({
    targetPath: dest,
    version: getPackageVersion(),
    fetchImpl: async url => url.endsWith('.sha256')
      ? new Response(`${digest}  helper.exe\n`, { status: 200 })
      : new Response(sample, { status: 200 }),
  })
  assert.equal(readFileSync(`${dest}.sha256`, 'utf8').startsWith(digest), true)
  assert.equal(verifyExistingHelper(dest), true)
  writeFileSync(dest, Buffer.from('tampered'))
  assert.equal(verifyExistingHelper(dest), false)
  // An explicit override that fails re-verification is refused.
  assert.throws(
    () => resolveHelperBinary({ env: { DSH_REMINDER_HELPER_PATH: dest } }),
    /未通过 SHA-256 复验/,
  )

  // Oversized sha text and oversized binary are rejected while streaming.
  await assert.rejects(() => downloadHelperBinary({
    targetPath: join(dir, 'a.exe'),
    fetchImpl: async () => new Response('x'.repeat(5000), { status: 200 }),
  }), /过大/)
  await assert.rejects(() => downloadHelperBinary({
    targetPath: join(dir, 'b.exe'),
    maxBytes: 8,
    fetchImpl: async url => url.endsWith('.sha256')
      ? new Response(`${digest}  helper.exe\n`, { status: 200 })
      : new Response(sample, { status: 200 }),
  }), /过大/)
})

test('debug helper candidates need an explicit opt-in and downloads can be skipped', async () => {
  const isDebug = p => p.includes(join('target', 'debug')) && !p.endsWith('.sha256')
  const base = {
    platform: 'win32', arch: 'x64',
    resolvePkg: () => { throw Object.assign(new Error('not installed'), { code: 'MODULE_NOT_FOUND' }) },
    exists: isDebug,
    readVersion: getPackageVersion,
  }
  assert.equal(resolveHelperBinary({ ...base, env: {} }), undefined)
  assert.match(
    resolveHelperBinary({ ...base, env: { DSH_REMINDER_ALLOW_DEBUG_HELPER: '1' } }),
    /debug/,
  )
  await assert.rejects(() => ensureHelperBinary({
    platform: 'win32', arch: 'x64',
    env: { REMINDER_DSH_SKIP_HELPER_DOWNLOAD: '1' },
    resolvePkg: () => { throw Object.assign(new Error('not installed'), { code: 'MODULE_NOT_FOUND' }) },
    exists: () => false,
  }), /REMINDER_DSH_SKIP_HELPER_DOWNLOAD/)
})

test('a forged wav byteRate cannot hide a long clip, and invalid custom sounds fall back', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'reminder-sound-fix-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sampleRate = 8000, seconds = 6
  const clip = Buffer.alloc(44 + sampleRate * seconds * 2)
  clip.write('RIFF', 0)
  clip.writeUInt32LE(36 + sampleRate * seconds * 2, 4)
  clip.write('WAVE', 8)
  clip.write('fmt ', 12)
  clip.writeUInt32LE(16, 16)
  clip.writeUInt16LE(1, 20)
  clip.writeUInt16LE(1, 22)
  clip.writeUInt32LE(sampleRate, 24)
  clip.writeUInt32LE(sampleRate * 200, 28) // forged byteRate claims 0.06s
  clip.writeUInt16LE(2, 32)
  clip.writeUInt16LE(16, 34)
  clip.write('data', 36)
  clip.writeUInt32LE(sampleRate * seconds * 2, 40)
  assert.ok(Math.abs(soundDurationSeconds('forged.wav', clip) - 6) < 0.01)
  assert.throws(() => saveCustomSound('forged.wav', clip, dir), /5 秒/)

  writeFileSync(join(dir, 'notification-sound.wav'), Buffer.from('not a wav at all, just garbage bytes......'))
  assert.equal(customSoundPath(dir), undefined)
})

test('sound uploads are capped before buffering when the transport allows', async () => {
  const declared = new Request('http://localhost/api/reminder-dsh/sound?name=a.wav', {
    method: 'POST',
    headers: { 'content-length': String(3 * 1024 * 1024) },
    body: 'x',
  })
  await assert.rejects(() => readLimitedBody(declared), /过大/)

  const streamed = new Request('http://localhost/api/reminder-dsh/sound?name=a.wav', {
    method: 'POST',
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024))
        controller.enqueue(new Uint8Array(1024 * 1024))
        controller.enqueue(new Uint8Array(1024 * 1024))
        controller.close()
      },
    }),
    duplex: 'half',
  })
  await assert.rejects(() => readLimitedBody(streamed), /过大/)
})

test('reasoning effort picks an identifiable low tier or omits the field', async () => {
  assert.equal(lowestReasoningEffort({ reasoning: { efforts: [{ id: 'high' }, { id: 'low' }] } }), 'low')
  assert.equal(lowestReasoningEffort({ reasoning: { efforts: [{ id: 'xhigh' }, { id: 'medium' }] } }), undefined)
  assert.equal(lowestReasoningEffort({}), undefined)

  const errors = []
  const llm = {
    prepareCall: async route => ({
      config: route,
      stream: async function* () {
        for (let i = 0; i < 20; i++) yield { type: 'text-delta', text: 'x'.repeat(1000) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  }
  const text = await summarizeCompletion(llm, { summaryMaxChars: 60, summaryTimeoutSeconds: 2, message: 'm' }, {
    completedText: '任务已完成，全部测试通过。',
    route: { provider: 'p', model: 'm' },
    signal: new AbortController().signal,
    sessionId: 's',
  }, error => errors.push(error))
  assert.match(text, /摘录/)
  assert.match(errors[0].message, /输出过长/)
})

test('package, helper package, Cargo and optionalDependency versions agree', () => {
  const root = new URL('..', import.meta.url)
  const main = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
  const helper = JSON.parse(readFileSync(new URL('packages/helper-win32-x64/package.json', root), 'utf8'))
  const cargo = readFileSync(new URL('native/Cargo.toml', root), 'utf8')
  const cargoVersion = cargo.match(/^version\s*=\s*"([^"]+)"/m)[1]
  assert.equal(helper.version, main.version)
  assert.equal(cargoVersion, main.version)
  // The helper subpackage is not on npm yet, so it must not be declared
  // under optionalDependencies until it is published: an unpublished
  // optional dependency has no lockfile entry and breaks `npm ci`.
  // Once published, declare it at the main version and regenerate the lock.
  const optionalSpec = main.optionalDependencies?.['@kesike/reminder-dsh-win32-x64']
  if (optionalSpec !== undefined) assert.equal(optionalSpec, main.version)
  const lock = JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8'))
  assert.deepEqual(lock.packages[''].optionalDependencies ?? {}, main.optionalDependencies ?? {})
})

test('a stored empty title does not block saving other settings', async () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  let entry
  const window = { __ModuleLoader__: { load: value => { entry = value } } }
  new Function('window', source)(window)

  const hookSlots = []
  let hookIndex = 0
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useRef: initial => {
      const index = hookIndex++
      hookSlots[index] ??= { current: initial }
      return hookSlots[index]
    },
    useState: initial => {
      const index = hookIndex++
      if (!(index in hookSlots)) hookSlots[index] = initial
      return [hookSlots[index], value => {
        hookSlots[index] = typeof value === 'function' ? value(hookSlots[index]) : value
      }]
    },
    useEffect: () => {},
    useId: () => `id-${hookIndex++}`,
    useSyncExternalStore: () => { throw new Error('not used') },
  }
  const primitives = { Switch: 'Switch', Button: 'Button', Input: 'Input', Tag: 'Tag' }
  const plugin = entry.factory(name => name === 'react' ? React : primitives)

  let settingsComponent
  const snapshot = {
    status: 'ready', writable: true,
    value: { popup: { title: '', message: '  ', enabled: true }, taskbar: { enabled: false, windowTitle: '' } },
  }
  plugin.apply({
    effect: () => {},
    locale: { register: () => {}, bind: () => key => key },
    configForms: { get: () => ({}) },
    inject: () => {},
    slots: {
      inject: (name, register) => register(),
      register: (options, component) => {
        if (options.name === 'settings.section') settingsComponent = component
      },
    },
  })
  assert.ok(settingsComponent)

  const savedOps = []
  const render = () => {
    hookIndex = 0
    return settingsComponent({
      usePreferences: select => select(snapshot),
      saveSettings: ops => { savedOps.push(ops); return true },
      soundEndpoint: undefined,
      view: 'section',
      t: key => key,
    })
  }
  const collect = (node, out = []) => {
    if (Array.isArray(node)) node.forEach(child => collect(child, out))
    else if (node && typeof node === 'object' && 'type' in node) {
      out.push(node)
      collect(node.children, out)
    }
    return out
  }

  let tree = collect(render())
  // No validation alert is shown for the stored empty title/message.
  assert.equal(tree.some(node => node.children.includes('validationAlert')), false)
  // Edit the interval, then save: it must not be blocked by the empty title.
  const interval = tree.find(node => node.type === 'Input' && node.props.value === '10')
  assert.ok(interval)
  interval.props.onChange({ target: { value: '20' } })
  tree = collect(render())
  const save = tree.find(node => node.type === 'Button' && node.children.includes('saveChanges'))
  assert.ok(save)
  assert.equal(save.props.disabled, false)
  save.props.onClick()
  await flush()
  assert.deepEqual(savedOps, [[{ op: 'set', path: ['popup', 'durationSeconds'], value: 20 }]])
})

test('newest completion keeps both actions under route pressure', async t => {
  const fake = fakeHost()
  const notifier = createWindowsToast(config, fake.launch)
  t.after(() => notifier.dispose())
  for (let i = 0; i < 257; ++i) await notifier.notify({ onOpen() {}, onReply() {} })
  const host = fake.hosts[0]
  for (const index of [0, 256]) {
    const item = host.payloads[index]
    for (const argument of [item.open, item.reply]) {
      host.stdout.write(JSON.stringify({ type: 'activate', id: index, argument, input: { reply: 'test' } }) + '\n')
    }
  }
  await flush()
  assert.deepEqual(host.acks.map(x => x.ok), [false, false, true, true])
})

test('resolver skips stale candidates and rejects an incompatible override', () => {
  const base = { platform: 'win32', arch: 'x64', env: {}, version: '0.2.7',
    exists: p => p.endsWith('.exe'), readVersion: () => '0.2.6' }
  assert.equal(resolveHelperBinary(base), undefined)
  assert.throws(() => resolveHelperBinary({ ...base, env: { DSH_REMINDER_HELPER_PATH: 'old.exe' } }), /版本/)
})
