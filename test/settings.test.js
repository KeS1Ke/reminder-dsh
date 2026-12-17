import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { Config, startReminderRuntime } from '../src/index.js'
import { createPopupModule } from '../src/modules/popup/index.js'
import { createTaskbarModule } from '../src/modules/taskbar/index.js'

const flush = () => new Promise(resolve => setImmediate(resolve))

test('real Loader updates the enabled reference and runtime without remounting', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Loader)
  ctx.provide('llm', {})
  const shown = []
  let mounts = 0, captured, shutdowns = 0
  const notifier = {
    notify: options => new Promise(resolve => {
      shown.push(options)
      options.signal.addEventListener('abort', () => resolve(), { once: true })
    }),
    dispose: () => { shutdowns++ },
  }
  ctx.loader.builtins.reminder = { Config, apply(owner, config) {
    mounts++
    captured = config
    startReminderRuntime(owner, config, { popup: createPopupModule(owner, config.popup, notifier), taskbar: { notify: async () => {}, update() {}, dispose() {} } })
  } }
  const id = await ctx.loader.create({ name: 'cordis:reminder', config: { popup: { enabled: false } } })
  const entry = ctx.loader.resolve(id)
  const fiber = entry.fiber
  await fiber.await()
  const reference = captured.popup.enabled
  const complete = (name, header = {}) => {
    const agent = { session: { id: name, header } }
    fiber.ctx.emit('agent/status', { agent, status: 'running' })
    fiber.ctx.emit('session/event', agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    fiber.ctx.emit('agent/status', { agent, status: 'idle' })
  }
  complete('while-off')
  await flush()
  assert.equal(shown.length, 0)
  await entry.update({ config: { popup: { enabled: true } } })
  assert.equal(reference.get(), true)
  assert.equal(captured.popup.enabled, reference)
  assert.equal(entry.fiber, fiber)
  assert.equal(mounts, 1)
  complete('child', { origin: 'subagent' })
  complete('main')
  complete('queued')
  await flush()
  assert.deepEqual(shown.map(item => item.sessionId), ['main'])
  await entry.update({ config: { popup: { enabled: true, durationSeconds: 25 } } })
  assert.equal(captured.popup.durationSeconds.get(), 25)
  assert.equal(mounts, 1)
  await entry.update({ config: { popup: { enabled: false } } })
  await flush()
  assert.equal(shown[0].signal.aborted, true)
  assert.equal(shutdowns, 0)
  await entry.update({ config: { popup: { enabled: true } } })
  complete('new-main')
  await flush()
  assert.deepEqual(shown.map(item => item.sessionId), ['main', 'new-main'])
  assert.equal(mounts, 1)
  await fiber.dispose()
  assert.equal(shutdowns, 1)
  assert.equal(shown[1].signal.aborted, true)
})

test('settings select taskbar only, popup only, both, or neither without remounting', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('llm', {})
  await ctx.plugin(Loader)
  const calls = [], stops = []
  let mounts = 0
  ctx.loader.builtins.modules = { Config, apply(owner, config) {
    mounts++
    startReminderRuntime(owner, config, {
      taskbar: createTaskbarModule(config.taskbar, {
        notify: async options => { calls.push('taskbar:' + options.sessionId) },
        stop: () => stops.push('taskbar'), dispose() {},
      }),
      popup: createPopupModule(owner, config.popup, {
        notify: async options => { calls.push('popup:' + options.sessionId) },
        dispose() {},
      }),
    })
  } }
  const id = await ctx.loader.create({ name: 'cordis:modules', config: { taskbar: { enabled: false }, popup: { enabled: false, durationSeconds: 1 } } })
  const entry = ctx.loader.resolve(id), fiber = entry.fiber
  await fiber.await()
  const complete = (id, header = {}) => {
    const agent = { session: { id, header } }
    fiber.ctx.emit('agent/status', { agent, status: 'running' })
    fiber.ctx.emit('session/event', agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    fiber.ctx.emit('agent/status', { agent, status: 'idle' })
  }
  const select = async (taskbar, popup) => {
    await entry.update({ config: { taskbar: { enabled: taskbar }, popup: { enabled: popup, durationSeconds: 1 } } })
  }
  complete('neither'); await flush()
  await select(true, false)
  complete('taskbar'); complete('child', { origin: 'subagent' }); await flush()
  await select(false, true)
  complete('popup'); await flush()
  await select(false, false)
  await select(true, true)
  complete('both'); await flush()
  // Toggling the popup off and on does not reset the minimum send interval,
  // so the second popup waits out the remaining second.
  assert.deepEqual(calls, ['taskbar:taskbar', 'popup:popup', 'taskbar:both'])
  await new Promise(resolve => setTimeout(resolve, 1100))
  await flush()
  assert.deepEqual(calls, ['taskbar:taskbar', 'popup:popup', 'taskbar:both', 'popup:both'])
  assert.ok(stops.length > 0)
  assert.equal(mounts, 1)
  assert.equal(entry.fiber, fiber)
})

test('pending user questions open the owning session without answering or approving', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const config = Config({})
  const shown = []
  ctx.provide('sessionTitle', { get: () => ({ title: '阅读项目' }) })
  const popup = createPopupModule(ctx, config.popup, { notify: item => shown.push(item), dispose() {} })
  startReminderRuntime(ctx, config, { popup })
  const request = { agent: { session: { id: 'q1' } }, questions: [{ question: '选择哪项？' }, { question: '继续吗？' }] }
  const ask = (data, answer) => ctx.waterfall('user-questions/request', data, () => answer)
  const pending = Promise.withResolvers()
  const result = ask(request, pending.promise)
  await flush()
  assert.equal(shown.length, 1)
  const toast = shown[0]
  assert.equal(toast.title, '阅读项目')
  assert.match(toast.message, /待回答.*2.*选择哪项？/)
  assert.equal(toast.sessionId, 'q1')
  assert.equal(typeof toast.onOpen, 'function')
  assert.equal(toast.onDecision, undefined)
  assert.equal(toast.onReply, undefined)
  assert.equal(toast.signal.aborted, false)
  const answer = { answers: [] }
  pending.resolve(answer)
  assert.equal(await result, answer)
  assert.equal(toast.signal.aborted, true)
  await ask(request, answer)
  const cancelled = Promise.withResolvers()
  const controller = new AbortController()
  const wait = ask({ ...request, signal: controller.signal }, cancelled.promise)
  controller.abort()
  await flush()
  cancelled.resolve(answer)
  await wait
  assert.equal(shown.length, 1)
})

test('disabling summaries hides prepared text and cancels active calls without losing titles', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Loader)
  let popup, pending
  const shown = []
  ctx.provide('llm', { prepareCall: async ({ model }, signal) => {
    if (model === 'slow') {
      pending = signal
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    }
    return { async *stream() { yield { type: 'text-delta', text: 'summary' }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  } })
  ctx.loader.builtins.reminder = { Config, apply(owner, config) {
    popup = createPopupModule(owner, config.popup, { notify: o => shown.push([o.title, o.message]), dispose() {} })
    startReminderRuntime(owner, config, { popup })
  } }
  const entry = ctx.loader.resolve(await ctx.loader.create({ name: 'cordis:reminder', config: { popup: { durationSeconds: 1 } } }))
  await entry.fiber.await()
  const send = model => popup.notify({ sessionTitle: model, completedText: 'test', route: { provider: 'test', model } })
  await send('first')
  const jobs = [send('ready'), send('slow')]
  await flush()
  await entry.update({ config: { popup: { durationSeconds: 1, showSummary: false } } })
  assert.equal(pending.aborted, true)
  await Promise.all(jobs)
  assert.deepEqual(shown, [['first', 'summary'], ['ready', ''], ['slow', '']])
})
