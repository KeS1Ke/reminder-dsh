import { spawn } from 'node:child_process'
import { captureStderr, helperEnv, normalizeHelperSpawnError, resolveLaunchTarget, writeJsonLine } from '../native-process.js'

// The helper clears the badge on focus; the lifetime only stops a forgotten process from living forever.
const badgeMinutes = 120

/**
 * Coalesce taskbar badges for the same app; keep one helper process and
 * update its unread count. notify() resolves as soon as the count has been
 * submitted; the badge lifetime (up to badgeMinutes) is managed internally
 * so callers never hold a pending promise for hours. Failures after
 * submission are reported through onError instead of rejecting notify().
 */
export function createTaskbarNotifier({ isEnabled, getWindowTitle, onError }, launch = spawn, helper) {
  let active, starting, disposed = false, count = 0

  function stop(state = active) {
    if (!state || state.stopping) return
    state.stopping = true
    writeJsonLine(state.child, { type: 'stop' })
    state.killTimer = setTimeout(() => state.child.kill(), 2000)
    state.killTimer.unref?.()
  }
  function start(exe) {
    const child = launch(exe, ['taskbar-badge'], {
      env: helperEnv(), windowsHide: true, shell: false, stdio: ['pipe', 'ignore', 'pipe'],
    })
    const state = { child, subscribers: new Set(), stopping: false }
    let resolve, reject, timeoutError, stdinError, finished = false
    const readStderr = captureStderr(child.stderr)
    state.done = new Promise((yes, no) => { resolve = yes; reject = no })
    state.done.catch(error => {
      if (!state.stopping && !disposed) onError?.(error)
    })
    const finish = failure => {
      if (finished) return
      finished = true
      clearTimeout(state.timeout)
      clearTimeout(state.killTimer)
      if (active === state) { active = undefined; count = 0 }
      for (const subscriber of state.subscribers) subscriber.cleanup()
      state.subscribers.clear()
      if (failure && !state.stopping && !disposed) reject(failure)
      else resolve()
    }
    child.on('error', failure => finish(normalizeHelperSpawnError(failure, '任务栏辅助程序', exe)))
    child.on('close', code => {
      if (timeoutError) return finish(timeoutError)
      if (code !== 0 && code !== null) return finish(new Error(`任务栏角标失败：${readStderr() || code}`))
      if (code === 0) return finish()
      const text = readStderr()
      if (text) return finish(new Error(`任务栏角标失败：${text}`))
      finish(stdinError ?? new Error(`任务栏角标失败：${code}`))
    })
    child.stdin.on('error', failure => {
      if (failure?.code === 'EPIPE' && state.stopping) return
      stdinError = failure
      child.kill()
    })
    state.timeout = setTimeout(() => { timeoutError = new Error('任务栏角标进程超时'); child.kill() }, (badgeMinutes + 1) * 60_000)
    state.timeout.unref?.()
    writeJsonLine(child, { hostPid: process.pid, windowTitle: getWindowTitle(), count, maxMinutes: badgeMinutes })
    return state
  }
  // Track which sessions still care about the badge; when the last one goes
  // away the helper is stopped. This never blocks the notify() caller.
  function subscribe(state, signal) {
    if (!signal) return
    const subscriber = {
      cleanup() {
        signal.removeEventListener('abort', subscriber.abort)
      },
      abort() {
        state.subscribers.delete(subscriber)
        if (!state.subscribers.size) stop(state)
      },
    }
    state.subscribers.add(subscriber)
    signal.addEventListener('abort', subscriber.abort, { once: true })
  }
  function submit(state, signal) {
    subscribe(state, signal)
  }
  async function notify({ signal } = {}) {
    if (disposed || !isEnabled() || signal?.aborted) return
    if (active?.stopping) {
      await active.done.catch(() => {})
      return notify({ signal })
    }
    if (active) {
      count = Math.min(count + 1, 100)
      writeJsonLine(active.child, { type: 'set', count })
      submit(active, signal)
      return
    }
    if (starting) {
      await starting
      return notify({ signal })
    }

    const target = resolveLaunchTarget(launch, helper)
    if (target.exe) {
      count = 1
      active = start(target.exe)
      submit(active, signal)
      return
    }

    // Download failures still reject: nothing was submitted yet.
    starting = target.promise.finally(() => { starting = undefined })
    const exe = await starting
    if (disposed || !isEnabled() || signal?.aborted) return
    if (active) {
      count = Math.min(count + 1, 100)
      writeJsonLine(active.child, { type: 'set', count })
    } else {
      count = 1
      active = start(exe)
    }
    submit(active, signal)
  }
  return {
    notify,
    stop: () => stop(),
    dispose() { disposed = true; stop() },
  }
}
