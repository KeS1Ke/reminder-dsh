import { randomBytes } from 'node:crypto'

const replyLifetimeMs = 24 * 60 * 60 * 1000
const maxReplyChars = 8000
const defaultMaxRoutes = 256
// Optional <instance>: prefix lets several DSH instances share one protocol
// without accepting each other's activations.
const openPattern = /^(?:([a-f0-9]{32}):)?([a-f0-9]{32}):open$/
const decisionPattern = /^(?:([a-f0-9]{32}):)?([a-f0-9]{32}):decision$/
const replyPattern = /^(?:([a-f0-9]{32}):)?([a-f0-9]{32})$/

/** Route a local Windows activation to the callback captured when its toast was sent. */
export function createToastReplies({
  instanceId, maxRoutes = defaultMaxRoutes, lifetimeMs = replyLifetimeMs,
} = {}) {
  const routes = new Map()
  let disposed = false

  function add(route, signal, suffix, peers, group = new Set()) {
    const token = randomBytes(16).toString('hex')
    const entry = {
      ...route, group, token,
      argument: `${instanceId ? `${instanceId}:` : ''}${token}${suffix}`,
      release() {
        signal?.removeEventListener('abort', onAbort)
        clearTimeout(timer)
        routes.delete(token)
        peers?.delete(entry)
        group.delete(entry)
      },
    }
    function onAbort() { entry.release() }
    const timer = setTimeout(() => entry.release(), lifetimeMs).unref()
    routes.set(token, entry)
    peers?.add(entry)
    group.add(entry)
    signal?.addEventListener('abort', onAbort, { once: true })
    // Evict a whole notification, never the open action of the toast being built.
    while (routes.size > maxRoutes) {
      const oldest = routes.values().next().value
      for (const member of [...oldest.group]) member.release()
    }
    return entry
  }

  function lookup(match) {
    if (!match) return undefined
    const [, prefix, token] = match
    // With an instance configured, a bare (prefix-less) token is foreign.
    if (instanceId && prefix !== instanceId) return undefined
    if (!instanceId && prefix) return undefined
    return routes.get(token)
  }

  function touch(route) {
    // Refresh LRU position for repeatable routes.
    for (const entry of route.group) {
      routes.delete(entry.token)
      routes.set(entry.token, entry)
    }
  }

  /**
   * Validate and start delivery. The callback runs synchronously so a
   * sync failure (stale approval, closed session) is reported in the ack
   * (accepted:false) instead of being swallowed after an ok ack; only a
   * returned promise settles later via `delivery`. One-shot routes are
   * consumed by the first activation: repeats are rejected, not re-acked.
   */
  function accept(argument, input) {
    const rejected = { accepted: false, delivery: Promise.resolve(false) }
    if (disposed || typeof argument !== 'string') return rejected
    const runSync = fn => {
      try {
        const result = fn()
        return { accepted: true, delivery: Promise.resolve(result).then(() => true, () => false) }
      } catch {
        return rejected
      }
    }

    const openMatch = openPattern.exec(argument)
    if (openMatch) {
      const route = lookup(openMatch)
      if (!route?.onOpen) return rejected
      touch(route)
      return runSync(() => route.onOpen())
    }

    const decisionMatch = decisionPattern.exec(argument)
    if (decisionMatch) {
      const route = lookup(decisionMatch)
      if (!route?.onDecision) return rejected
      const decision = route.onDecision
      route.onDecision = undefined
      for (const peer of [...route.peers ?? []]) if (peer !== route) peer.release()
      const outcome = runSync(decision)
      route.delivery = outcome.delivery
      route.release()
      return outcome
    }

    const replyMatch = replyPattern.exec(argument)
    if (replyMatch) {
      const route = lookup(replyMatch)
      const text = typeof input?.reply === 'string' ? input.reply.trim() : ''
      if (!route?.onReply || !text || text.length > maxReplyChars) return rejected
      const reply = route.onReply
      route.onReply = undefined
      const outcome = runSync(() => reply(text))
      route.delivery = outcome.delivery
      route.release()
      return outcome
    }

    return rejected
  }

  return {
    register(onReply, signal, group) {
      if (disposed || signal?.aborted) return
      return add({ onReply }, signal, '', undefined, group)
    },
    /** Approval buttons: deciding through one route releases the other. */
    registerDecisionPair(handlers, signal, group = new Set()) {
      if (disposed || signal?.aborted) return undefined
      const peers = new Set()
      return handlers.map(handler => add({ onDecision: handler, peers }, signal, '', peers, group))
    },
    /** Body-click route: navigation repeats on every activation, unlike a one-shot reply. */
    registerOpen(onOpen, signal, group) {
      if (disposed || signal?.aborted) return
      return add({ onOpen }, signal, ':open', undefined, group)
    },
    accept,
    async dispatch(argument, input) {
      return accept(argument, input).delivery
    },
    dispose() {
      disposed = true
      for (const route of [...routes.values()]) route.release()
    },
  }
}
