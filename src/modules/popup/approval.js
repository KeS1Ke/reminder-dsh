import { excerpt } from './summary.js'
import { sessionTitleOf } from '../../reminder.js'

const sleep = (ms, signal) => new Promise(resolve => {
  if (signal.aborted) return resolve()
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
  const timer = setTimeout(done, ms)
  timer.unref?.()
  signal.addEventListener('abort', done, { once: true })
})

/** Share the exact pending Remote event with DSH's existing approval card. */
export function attachApprovalNotifications(ctx, notify, { retryDelayMs = 50, retryAttempts = 20 } = {}) {
  const { approval, typertGateway: gateway } = ctx
  const logger = ctx.logger('reminder-approval')
  // The gateway's public pending-event list omits request identity and cannot settle events.
  if (!(gateway.pendingRemoteEvents instanceof Map) || typeof gateway.settleRemoteEvent !== 'function') {
    logger.warn('当前 DSH 版本无法将审批请求接入 Windows 通知。')
    return
  }
  const lifetime = new AbortController()
  const requests = new WeakMap()
  ctx.effect(() => () => lifetime.abort())
  ctx.on('approval/request', (request, next) => {
    const previous = requests.get(request)
    if (previous) {
      // Reusing a request object would make its pending event ambiguous.
      previous.abort()
      return next()
    }
    const session = request.agent.session
    const pending = new AbortController()
    requests.set(request, pending)
    const decision = next()
    const signal = AbortSignal.any([lifetime.signal, pending.signal, ...(request.signal ? [request.signal] : [])])
    const finish = () => pending.abort()
    void Promise.resolve(decision).then(finish, finish)

    // Forwarding to the gateway runs asynchronously and can lag behind this
    // event, so poll briefly for the pending event instead of looking once.
    // Leave DSH's answerer in charge of the request either way: a missing
    // event or a failed toast never settles or blocks the approval itself.
    setImmediate(() => {
      void (async () => {
        let event
        for (let attempt = 0; attempt < retryAttempts && !signal.aborted; attempt++) {
          event = [...gateway.pendingRemoteEvents.values()].find(item =>
            item.frame?.event === 'approval/request' && item.source?.request === request && item.source.context?.subject === request.agent)
          if (event) break
          if (attempt + 1 < retryAttempts) await sleep(retryDelayMs, signal)
        }
        if (!event) {
          if (!signal.aborted) logger.warn('未找到审批请求的 pending event，Windows 审批通知未发送；请在 DSH 内处理。')
          return
        }
        const rawTool = typeof request.toolName === 'string' && request.toolName.trim()
          ? request.toolName : String(request.toolName ?? '').trim() || 'tool'
        const tool = excerpt(rawTool, 64)
        const description = request.reason
        const reason = typeof description === 'string' && description.trim()
          ? excerpt(description, 220) : '点击通知查看请求详情。'
        await notify({
          sessionId: session.id,
          // The title stays the session title; the approval context moves into the body.
          title: sessionTitleOf(ctx, session) ?? `需要审批 · ${tool}`,
          message: `需要审批（${tool}）：${reason}`, signal,
          onDecision(outcome) {
            if (signal.aborted || request.agent.session !== session || approval.effectivePolicy(session) !== 'ask'
              || gateway.pendingRemoteEvents.get(event.id) !== event
              || (outcome !== 'allowed-once' && outcome !== 'rejected')) {
              throw new Error('审批请求已失效，请回到 DSH 查看。')
            }
            gateway.settleRemoteEvent(event, { kind: 'result', value: outcome })
          },
        })
      })().catch(error => {
        if (!signal.aborted) logger.warn(`审批通知失败：${error instanceof Error ? error.message : String(error)}`)
      })
    })
    return decision
  }, { prepend: true })
}
