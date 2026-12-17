/** Await preparation or a scheduling delay without retaining an aborted queue entry. */
function interruptible(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function waitUntil(time, signal) {
  const delay = Math.max(0, time - Date.now())
  if (!delay) return Promise.resolve()
  let timer
  const waiting = new Promise(resolve => { timer = setTimeout(resolve, delay) })
  return interruptible(waiting, signal).finally(() => clearTimeout(timer))
}

/** FIFO completion queue with a live interval between Windows toast submissions. */
export function createReminderQueue({ prepare, show, enabled = true, intervalSeconds = 10, prepareConcurrency = 3, maxPending = 64, maxAgeMs = 600_000 }) {
  const pending = [], live = new Set()
  let running = false, disposed = false, lastSentAt, reschedule
  // Preparation (AI summary) runs ahead of the FIFO show order, but only a
  // few model calls at a time so a burst of completions cannot fan out.
  let preparing = 0
  const prepareWaiters = []

  function acquirePrepare(signal) {
    if (signal.aborted) return Promise.reject(signal.reason)
    if (preparing < prepareConcurrency) {
      preparing++
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject }
      waiter.abort = () => {
        const index = prepareWaiters.indexOf(waiter)
        if (index >= 0) prepareWaiters.splice(index, 1)
        reject(signal.reason)
      }
      signal.addEventListener('abort', waiter.abort, { once: true })
      waiter.signal = signal
      prepareWaiters.push(waiter)
    })
  }

  function releasePrepare() {
    const waiter = prepareWaiters.shift()
    if (waiter) {
      waiter.signal.removeEventListener('abort', waiter.abort)
      waiter.resolve() // slot transfers; `preparing` stays the same
    } else {
      preparing--
    }
  }

  async function waitForSlot(signal) {
    while (lastSentAt !== undefined && Date.now() < lastSentAt + intervalSeconds * 1000) {
      const delay = new AbortController()
      reschedule = delay
      try { await waitUntil(lastSentAt + intervalSeconds * 1000, AbortSignal.any([signal, delay.signal])) }
      catch (error) { if (signal.aborted || !delay.signal.aborted) throw error }
      finally { if (reschedule === delay) reschedule = undefined }
    }
  }

  async function pump() {
    if (running) return
    running = true
    try {
      while (pending.length) {
        const item = pending.shift()
        try {
          const prepared = await interruptible(item.prepared, item.signal)
          if (prepared.error) throw prepared.error
          await waitForSlot(item.signal)
          item.signal.throwIfAborted()
          item.sending = true
          clearTimeout(item.expiry)
          await show({ ...item.options, ...prepared.value, signal: item.signal })
          if (!item.signal.aborted) lastSentAt = Date.now()
          item.resolve()
        } catch (error) {
          if (item.signal.aborted) item.resolve()
          else item.reject(error)
        } finally { remove(item) }
      }
    } finally { running = false }
  }

  function remove(item) {
    clearTimeout(item.expiry)
    item.signal.removeEventListener('abort', item.cancel)
    live.delete(item)
  }

  function clear() {
    for (const item of live) item.controller.abort()
    // Keep lastSentAt: toggling the module must not reset the minimum
    // interval between toast submissions.
  }

  return {
    enqueue(options) {
      if (disposed || !enabled || options.signal?.aborted) return Promise.resolve()
      const controller = new AbortController()
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
      return new Promise((resolve, reject) => {
        const item = { options, controller, signal, resolve, reject }
        // Only waiting completions can be superseded. Never abort a submitted toast's reply.
        const waiting = [...live].filter(job => !job.sending && !job.signal.aborted)
        const previous = options.sessionId && waiting.find(job => job.options.sessionId === options.sessionId)
        if (previous) previous.controller.abort()
        else if (waiting.length >= maxPending) waiting[0].controller.abort()
        item.cancel = () => {
          const index = pending.indexOf(item)
          if (index < 0) return // pump owns the current item
          pending.splice(index, 1)
          remove(item)
          resolve()
        }
        signal.addEventListener('abort', item.cancel, { once: true })
        item.expiry = setTimeout(() => controller.abort(), maxAgeMs)
        // Prepare concurrently (bounded) but reserve FIFO position before any model call settles.
        item.prepared = (async () => {
          await acquirePrepare(signal)
          try {
            signal.throwIfAborted()
            return await prepare({ ...options, signal })
          } finally {
            releasePrepare()
          }
        })().then(value => ({ value }), error => ({ error }))
        live.add(item)
        pending.push(item)
        void pump()
      })
    },
    setEnabled(value) {
      enabled = value
      if (!enabled) clear()
    },
    setIntervalSeconds(value) {
      if (value === intervalSeconds) return
      intervalSeconds = value
      reschedule?.abort()
    },
    dispose() { disposed = true; enabled = false; clear() },
  }
}
