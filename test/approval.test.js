import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { attachApprovalNotifications } from '../src/modules/popup/approval.js'

const flush = () => new Promise(resolve => setImmediate(resolve))

function fixture(t, titleSnapshot = { title: '修复登录流程' }, titleInputOf) {
  const ctx = new Context(), notifications = []
  t.after(() => ctx.fiber.dispose())
  const pendingRemoteEvents = new Map()
  const gateway = {
    pendingRemoteEvents,
    settleRemoteEvent(event, outcome) {
      assert.equal(pendingRemoteEvents.get(event.id), event)
      pendingRemoteEvents.delete(event.id)
      event.resolve(outcome.value)
    },
  }
  let policy = 'ask', sequence = 0
  ctx.provide('approval', { effectivePolicy: () => policy })
  ctx.provide('typertGateway', gateway)
  if (titleSnapshot) ctx.provide('sessionTitle', { get: () => titleSnapshot, titleInputOf })
  attachApprovalNotifications(ctx, options => notifications.push(options))
  ctx.on('approval/request', request => {
    const decision = Promise.withResolvers()
    const id = String(++sequence)
    queueMicrotask(() => pendingRemoteEvents.set(id, {
      id, frame: { event: 'approval/request' }, source: { request, context: { subject: request.agent } },
      resolve: decision.resolve,
    }))
    return decision.promise
  })
  const agent = { session: { id: 'original' } }
  return {
    notifications, agent, pendingRemoteEvents,
    ask: (options = {}) => ctx.waterfall('approval/request', { agent, toolName: 'bash', reason: '需要访问工作区外的文件', ...options }, () => 'unavailable'),
    answerInDsh: (id, outcome) => gateway.settleRemoteEvent(pendingRemoteEvents.get(id), { kind: 'result', value: outcome }),
    changePolicy: value => { policy = value },
  }
}

test('allow and reject settle only the exact pending request, even for identical tools in the same session', async t => {
  const h = fixture(t)
  const first = h.ask(), second = h.ask()
  await flush()
  assert.equal(h.notifications.length, 2)
  assert.equal(h.notifications[0].title, '修复登录流程')
  assert.equal(h.notifications[0].message, '需要审批（bash）：需要访问工作区外的文件')
  assert.equal(h.notifications[0].sessionId, 'original')
  h.notifications[1].onDecision('rejected')
  assert.equal(await second, 'rejected')
  assert.equal(h.pendingRemoteEvents.size, 1)
  h.notifications[0].onDecision('allowed-once')
  assert.equal(await first, 'allowed-once')
  assert.throws(() => h.notifications[0].onDecision('rejected'), /已失效/)
})

test('approval keeps the session title, falling back to the tool name without one', async t => {
  const titled = fixture(t), untitled = fixture(t, null)
  titled.ask()
  untitled.ask({ toolName: 'write' })
  await flush()
  assert.equal(titled.notifications[0].title, '修复登录流程')
  assert.equal(untitled.notifications[0].title, '需要审批 · write')
  assert.equal(untitled.notifications[0].message, '需要审批（write）：需要访问工作区外的文件')
})

test('approval from the DSH card makes the notification action stale', async t => {
  const h = fixture(t), decision = h.ask()
  await flush()
  h.answerInDsh('1', 'rejected')
  assert.equal(await decision, 'rejected')
  assert.equal(h.notifications[0].signal.aborted, true)
  assert.throws(() => h.notifications[0].onDecision('allowed-once'), /已失效/)
})

test('native approval fails closed after a policy change, abort or session switch', async t => {
  const h = fixture(t), original = h.agent.session
  const controller = new AbortController()
  const decision = h.ask({ signal: controller.signal })
  await flush()
  const notification = h.notifications[0]
  h.changePolicy('never')
  assert.throws(() => notification.onDecision('allowed-once'), /已失效/)
  h.changePolicy('ask')
  h.agent.session = { id: 'another' }
  assert.throws(() => notification.onDecision('allowed-once'), /已失效/)
  h.agent.session = original
  controller.abort()
  assert.throws(() => notification.onDecision('allowed-once'), /已失效/)
  h.answerInDsh('1', 'cancelled')
  assert.equal(await decision, 'cancelled')
})

test('malformed approval payload inside setImmediate is contained and logged', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const warnings = [], notifications = []
  ctx.logger.exporter({ export: msg => { if (msg.type === 'warn') warnings.push(msg) } })
  const pendingRemoteEvents = new Map()
  ctx.provide('approval', { effectivePolicy: () => 'ask' })
  ctx.provide('typertGateway', { pendingRemoteEvents, settleRemoteEvent() {} })
  attachApprovalNotifications(ctx, options => notifications.push(options))

  const requestMissingTool = { agent: { session: { id: 's1' } }, toolName: undefined, reason: 'check' }
  ctx.on('approval/request', request => {
    pendingRemoteEvents.set('1', {
      id: '1', frame: { event: 'approval/request' }, source: { request, context: { subject: request.agent } },
    })
    return new Promise(() => {})
  })
  void ctx.waterfall('approval/request', requestMissingTool, () => 'unavailable')
  await flush()
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].title, '需要审批 · tool')

  // Also ensure an unexpected throw inside setImmediate (e.g., broken gateway iterator) is caught and logged.
  pendingRemoteEvents.values = () => { throw new Error('gateway corrupted') }
  void ctx.waterfall('approval/request', { agent: { session: { id: 's2' } }, toolName: 'bash' }, () => 'unavailable')
  await flush()
  assert.ok(warnings.some(msg => String(msg.args[0]).includes('gateway corrupted')))
})

test('approval expands only the matching fallback title and bounds the preview', async t => {
  const title = '给kimicode里的OpenCode go订阅加上'
  const snapshot = { title, source: { kind: 'fallback' }, messageSeqs: [11] }
  const full = title + '请求头'
  const first = { seq: 11, text: full + '\nprivate second line' }
  const h = fixture(t, snapshot, () => ({ first }))
  h.ask()
  await flush()
  assert.equal(h.notifications[0].title, full)
  first.text = full + '，避免会话路由失败。'
  h.ask()
  await flush()
  assert.equal(h.notifications.at(-1).title, first.text)
  first.text = full + '测试'.repeat(80)
  h.ask()
  await flush()
  const preview = h.notifications.at(-1).title
  assert.ok(preview.startsWith(full) && preview.endsWith('…') && preview.length < 50)
})

test('approval preserves explicit titles and falls back safely on missing or stale input', async t => {
  for (const [kind, input] of [
    ['user', () => ({ first: { seq: 1, text: '标题补充' } })],
    ['provider', () => ({ first: { seq: 1, text: '标题补充' } })],
    ['fallback', () => ({ first: { seq: 2, text: '标题补充' } })],
    ['fallback', () => ({ first: { seq: 1, text: '其他内容' } })],
    ['fallback', () => { throw new Error('unavailable') }],
    ['fallback', undefined],
  ]) {
    const h = fixture(t, { title: '标题', source: { kind }, messageSeqs: [1] }, input)
    h.ask()
    await flush()
    assert.equal(h.notifications[0].title, '标题')
  }
})
