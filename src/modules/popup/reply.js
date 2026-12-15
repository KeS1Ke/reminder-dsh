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

  function add(route, signal, suffix, peers) {
    const token = randomBytes(16).toString('hex')
    // Callers can replace entry.release; the timer and abort path must see that replacement.
    const entry = {
      ...route,
      argument: `${instanceId ? `${instanceId}:` : ''}${token}${suffix}`,
      release() {
        signal?.removeEventListener('abort', onAbort)
        clearTimeout(timer)
        routes.delete(token)
        peers?.delete(entry)
      },
    }
    function onAbort() { entry.release() }
    const timer = setTimeout(() => entry.release(), lifetimeMs).unref()
    routes.set(token, entry)
    peers?.add(entry)
    signal?.addEventListener('abort', onAbort, { once: true })
    // Bound retained routes (open routes included): evict least recently used.
    while (routes.size > maxRoutes) {
      const oldest = routes.values().next().value
      if (!oldest || oldest === entry) break
      oldest.release()
    }
    return entry
  }

  function lookup(match) {
    if (!match) return undefined
    const [, prefix, token] = match
    if (prefix && instanceId && prefix !== instanceId) return undefined
    return routes.get(token)
  }

  function touch(route) {
    // Refresh LRU position for repeatable routes.
    for (const [token, entry] of routes) {
      if (entry === route) {
        routes.delete(token)
        routes.set(token, entry)
        return
      }
    }
  }

  /**
   * Validate and start delivery synchronously. `accepted` means the route
   * was received (the ack semantics shared with the helper); `delivery`
   * settles later with the callback outcome and never rejects.
   */
  function accept(argument, input) {
    const rejected = { accepted: false, delivery: Promise.resolve(false) }
    if (disposed || typeof argument !== 'string') return rejected

    const openMatch = openPattern.exec(argument)
    if (openMatch) {
      const route = lookup(openMatch)
      if (!route?.onOpen) return rejected
      touch(route)
      const delivery = Promise.resolve().then(() => route.onOpen()).then(() => true, () => false)
      return { accepted: true, delivery }
    }

    const decisionMatch = decisionPattern.exec(argument)
    if (decisionMatch) {
      const route = lookup(decisionMatch)
      if (!route || (!route.onReply && !route.delivery)) return rejected
      if (!route.delivery) {
        const decision = route.onReply
        route.onReply = undefined
        // One decision settles the request: release the sibling button route.
        for (const peer of [...route.peers ?? []]) if (peer !== route) peer.release()
        route.delivery = Promise.resolve().then(() => decision()).then(() => true, () => false)
      }
      return { accepted: true, delivery: route.delivery }
    }

    const replyMatch = replyPattern.exec(argument)
    if (replyMatch) {
      const route = lookup(replyMatch)
      const text = typeof input?.reply === 'string' ? input.reply.trim() : ''
      if (!route || (!route.onReply && !route.delivery) || !text || text.length > maxReplyChars) {
        return rejected
      }
      if (!route.delivery) {
        const reply = route.onReply
        route.onReply = undefined
        route.delivery = Promise.resolve().then(() => reply(text)).then(() => true, () => false)
      }
      return { accepted: true, delivery: route.delivery }
    }

    return rejected
  }

  return {
    register(onReply, signal) {
      if (disposed || signal?.aborted) return
      return add({ onReply }, signal, '')
    },
    /** Approval buttons: deciding through one route releases the other. */
    registerDecisionPair(handlers, signal) {
      if (disposed || signal?.aborted) return undefined
      const peers = new Set()
      return handlers.map(handler => add({ onReply: handler, peers }, signal, '', peers))
    },
    /** Body-click route: navigation repeats on every activation, unlike a one-shot reply. */
    registerOpen(onOpen, signal) {
      if (disposed || signal?.aborted) return
      return add({ onOpen }, signal, ':open')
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
