import { randomUUID } from 'node:crypto'

const defaultPendingTtlMs = 3 * 60 * 1000
const maxWaiters = 64

/** Keep the latest toast click until the focused GUI has opened its session. */
export function createSessionOpenRequests({ timeoutMs = 25_000, pendingTtlMs = defaultPendingTtlMs } = {}) {
  let pending, disposed = false, expiryTimer
  const waiters = new Set()

  function clearPending() {
    pending = undefined
    clearTimeout(expiryTimer)
    expiryTimer = undefined
  }

  function livePending() {
    if (pending && Date.now() >= pending.expiresAt) clearPending()
    return pending
  }

  return {
    request(sessionId) {
      if (disposed || typeof sessionId !== 'string' || sessionId === '') return
      const current = livePending()
      // Repeat clicks for the same session reuse the pending jump instead of
      // minting a new id that several windows would each try to open.
      if (current?.sessionId === sessionId) return
      clearPending()
      pending = { id: randomUUID(), sessionId, expiresAt: Date.now() + pendingTtlMs }
      expiryTimer = setTimeout(() => { if (pending?.sessionId === sessionId) clearPending() }, pendingTtlMs)
      expiryTimer.unref?.()
      const value = { id: pending.id, sessionId: pending.sessionId }
      for (const waiter of waiters) waiter(value)
    },
    take(acknowledgedId, signal) {
      if (disposed || signal?.aborted) return Promise.resolve()
      if (livePending()?.id === acknowledgedId) clearPending()
      const current = livePending()
      if (current) return Promise.resolve({ id: current.id, sessionId: current.sessionId })
      // Over capacity: signal busy so the route answers 429 and the
      // client backs off instead of tight-looping on an instant 204.
      if (waiters.size >= maxWaiters) return Promise.resolve({ busy: true })
      return new Promise(resolve => {
        const settle = value => {
          clearTimeout(timer)
          waiters.delete(settle)
          signal?.removeEventListener('abort', abort)
          resolve(value)
        }
        const abort = () => settle()
        const timer = setTimeout(abort, timeoutMs)
        waiters.add(settle)
        signal?.addEventListener('abort', abort, { once: true })
      })
    },
    dispose() {
      disposed = true
      clearPending()
      for (const waiter of waiters) waiter()
    },
  }
}
