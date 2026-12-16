import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  captureStderr, getInstanceId, helperEnv, normalizeHelperSpawnError, resolveLaunchTarget, writeJsonLine,
} from '../native-process.js'
import { getPackageVersion } from '../../native-helper.js'
import { createToastReplies } from './reply.js'
import { truncateText } from './summary.js'

const assetsDir = fileURLToPath(new URL('../../../assets', import.meta.url))
// Windows shows one banner per notification identity. The next identity stacks a new banner above the previous one.
const stackIds = ['KeS1Ke.DSH', 'KeS1Ke.DSH.2', 'KeS1Ke.DSH.3', 'KeS1Ke.DSH.4', 'KeS1Ke.DSH.5']
const maxTitleChars = 200
const maxMessageChars = 1000
const maxStdoutLineChars = 64 * 1024
const defaultShowTimeoutMs = 10_000
const defaultArmedTtlMs = 5 * 60 * 1000

export function createWindowsToast(config, launchHost = spawn, helper, options = {}) {
  const {
    showTimeoutMs = defaultShowTimeoutMs,
    armedTtlMs = defaultArmedTtlMs,
    logger = { warn() {} },
  } = options
  const lifetime = new AbortController()
  const replies = createToastReplies({ instanceId: getInstanceId() })
  let stackIndex = 0, nextId = 1, host, lastFailure
  const queue = []
  let pumping = false

  // Approvals jump ahead of queued completions so a backlog (or a slow
  // helper download queued behind one) cannot delay a decision prompt.
  // A separate approval host was rejected: it would register a second COM
  // activator / reply-keys hook for the same identity. In-flight work is
  // bounded by the show timeout instead.
  function enqueue(task, priority = false) {
    return new Promise((resolve, reject) => {
      const item = { task, priority, resolve, reject }
      if (priority) {
        const index = queue.findIndex(entry => !entry.priority)
        if (index >= 0) queue.splice(index, 0, item)
        else queue.push(item)
      } else {
        queue.push(item)
      }
      void pump()
    })
  }

  async function pump() {
    if (pumping) return
    pumping = true
    try {
      while (queue.length) {
        const item = queue.shift()
        try { item.resolve(await item.task()) }
        catch (error) { item.reject(error) }
      }
    } finally { pumping = false }
  }

  function handleActivation(state, msg) {
    // ack means "received": validate and start delivery, then acknowledge
    // immediately instead of waiting for the follow-up turn to finish.
    const { accepted, delivery } = replies.accept(msg.argument, msg.input)
    writeJsonLine(state.child, { type: 'ack', id: msg.id, ok: accepted })
    if (accepted) {
      delivery.then(ok => {
        if (!ok) logger.warn('通知回复投递失败，路由已失效或原会话已关闭。')
      })
    }
  }

  // One native helper process shows every later toast and hosts the COM activator & Enter hook.
  function startHost() {
    if (lifetime.signal.aborted) return Promise.reject(lifetime.signal.reason)
    if (host) return host.ready
    const target = resolveLaunchTarget(launchHost, helper)
    if (target.exe) return startWithExe(target.exe)
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(lifetime.signal.reason)
      lifetime.signal.addEventListener('abort', onAbort, { once: true })
      target.promise
        .then(exe => startWithExe(exe))
        .then(resolve, reject)
        .finally(() => lifetime.signal.removeEventListener('abort', onAbort))
    })
  }

  function startWithExe(exe) {
    if (lifetime.signal.aborted) throw lifetime.signal.reason
    if (host) return host.ready
    const child = launchHost(exe, ['toast-host', '--assets-dir', assetsDir], {
      // Whitelisted environment plus the instance identity; this also keeps
      // ELECTRON_RUN_AS_NODE out, so the activator launches dsh://open in GUI mode.
      env: helperEnv(), windowsHide: true, shell: false,
    })
    let buffer = '', settled = false
    const readStderr = captureStderr(child.stderr)
    const waiters = new Map()
    const state = { child, waiters }
    host = state
    const failWaiters = error => {
      for (const waiter of waiters.values()) waiter.reject(error)
      waiters.clear()
    }
    let timer
    state.ready = new Promise((resolve, reject) => {
      const finishReady = error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      // Drop a failed process immediately. Otherwise every later toast awaits the same rejected ready.
      const fail = error => {
        const normalized = normalizeHelperSpawnError(error, '通知辅助程序', exe)
        lastFailure = normalized
        if (host === state) host = undefined
        finishReady(normalized)
        failWaiters(normalized)
      }
      state.fail = fail
      timer = setTimeout(() => {
        fail(new Error('Windows 通知服务启动超时'))
        try { child.kill() } catch {}
      }, 15_000)
      child.stdout.setEncoding('utf8').on('data', chunk => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          if (line.length > maxStdoutLineChars) {
            fail(new Error('Windows 通知服务输出异常'))
            try { child.kill() } catch {}
            return
          }
          if (!line) continue
          let msg
          try {
            msg = JSON.parse(line)
          } catch {
            if (!settled) {
              fail(new Error(line))
              try { child.kill() } catch {}
            }
            continue
          }
          if (!settled) {
            if (msg.type === 'ready') {
              // Protocol negotiation: warn on a missing/unknown version but
              // keep working, so an older helper does not break every toast.
              if (msg.protocolVersion !== 1) {
                logger.warn(`通知辅助程序协议版本未知（${msg.protocolVersion ?? '无'}），按兼容模式继续。`)
              }
              if (msg.version !== undefined && msg.version !== getPackageVersion()) {
                logger.warn(`通知辅助程序版本 ${msg.version} 与插件版本 ${getPackageVersion()} 不一致。`)
              }
              finishReady()
            } else {
              fail(new Error(msg.error ?? line))
              try { child.kill() } catch {}
            }
            continue
          }
          if (msg.type === 'activate') {
            handleActivation(state, msg)
            continue
          }
          if (msg.type === 'error') {
            logger.warn(`通知辅助程序报告错误：${msg.error ?? '未知错误'}`)
            continue
          }
          if (msg.type === 'show-result') {
            const waiter = waiters.get(msg.id)
            if (!waiter) continue
            waiters.delete(msg.id)
            if (msg.ok) waiter.resolve()
            else {
              const error = new Error(msg.error || 'Windows 通知发送失败')
              error.showResult = true
              waiter.reject(error)
            }
          }
        }
        if (buffer.length > maxStdoutLineChars) {
          fail(new Error('Windows 通知服务输出异常'))
          try { child.kill() } catch {}
        }
      })
      child.stdin.on('error', () => {})
      child.once('error', fail)
      child.once('close', code => {
        fail(new Error(readStderr() || `Windows 通知服务退出 (${code})`))
      })
    })
    state.ready.catch(() => { if (host === state) host = undefined })
    return state.ready
  }

  function requestToast(payload) {
    const current = host
    if (!current?.child?.stdin?.writable) return Promise.reject(new Error('Windows 通知服务不可用'))
    const id = nextId++
    return new Promise((resolve, reject) => {
      let settled = false
      const waiter = {}
      const finish = (error, drop) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (drop) current.waiters.delete(id)
        if (error) reject(error)
        else resolve()
      }
      waiter.resolve = () => finish()
      waiter.reject = error => finish(error)
      current.waiters.set(id, waiter)
      // A show that never answers must not block the queue forever: kill the
      // host (the next toast restarts it) and reject every pending waiter.
      const timer = setTimeout(() => {
        const error = new Error('Windows 通知发送超时')
        error.code = 'SHOW_TIMEOUT'
        current.fail?.(error)
        finish(error, true)
        try { current.child.kill() } catch {}
      }, showTimeoutMs)
      timer.unref?.()
      const failWrite = error => {
        if (host === current) host = undefined
        finish(error, true)
        try { current.child.kill() } catch {}
      }
      try {
        current.child.stdin.write(JSON.stringify({ type: 'show', id, ...payload }) + '\n', 'utf8', error => {
          if (error) failWrite(error)
        })
      } catch (error) {
        failWrite(error)
      }
    })
  }

  async function ensureHost() {
    lastFailure = undefined
    // Ready can resolve in the same turn the process exits. Try once more before giving up.
    for (let attempt = 0; attempt < 2 && !host; attempt++) await startHost()
    if (!host && !lifetime.signal.aborted) {
      throw lastFailure ?? new Error('Windows 通知服务不可用')
    }
  }

  return {
    async notify({ title = config.title, message = config.message, signal, onReply, onDecision, onOpen, sound, fallbackSound } = {}) {
      signal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
      if (signal.aborted) return
      const payload = {
        title: truncateText(title ?? '', maxTitleChars),
        message: truncateText(message ?? '', maxMessageChars),
      }
      const routes = []
      let sent = false
      // Disarm only the process that was armed. A restarted host has its own Enter-to-send count.
      let armedHost, armedTimer
      const disarm = () => {
        clearTimeout(armedTimer)
        armedTimer = undefined
        const target = armedHost
        armedHost = undefined
        if (target) writeJsonLine(target.child, { type: 'reply-keys', armed: false })
      }
      const arm = () => {
        if (!onReply || armedHost === host) return
        if (writeJsonLine(host.child, { type: 'reply-keys', armed: true })) {
          armedHost = host
          // The global Enter hook must not stay armed indefinitely; the
          // reply route itself stays valid for the Send button.
          clearTimeout(armedTimer)
          armedTimer = setTimeout(disarm, armedTtlMs)
          armedTimer.unref?.()
        }
      }
      try {
        if (onOpen) {
          // Keep the jump available while the notification sits in the action center, even after this turn ended.
          const open = replies.registerOpen(onOpen, lifetime.signal)
          if (!open) return
          routes.push(open)
          // The body click is a background activation: it notifies this process, then opens the app.
          payload.open = open.argument
        }
        if (onDecision) {
          const pair = replies.registerDecisionPair([
            () => onDecision('allowed-once'),
            () => onDecision('rejected'),
          ], signal)
          if (!pair) return
          routes.push(...pair)
          payload.approval = pair.map((route, index) => ({
            label: index === 0 ? '允许' : '拒绝',
            argument: `${route.argument}:decision`,
          }))
        } else if (onReply) {
          const reply = replies.register(text => {
            disarm()
            return onReply(text)
          }, signal)
          if (!reply) return
          const release = reply.release
          reply.release = () => {
            disarm()
            release()
          }
          routes.push(reply)
          Object.assign(payload, { reply: reply.argument, replyPlaceholder: '回复 DSH', replyLabel: '发送' })
        }
        await enqueue(async () => {
          let currentSound = sound
          for (let attempt = 0; ; attempt++) {
            if (signal.aborted) return
            try { await ensureHost() }
            catch (error) { if (signal.aborted) return; throw error }
            if (signal.aborted) return
            payload.appId = stackIds[stackIndex]
            if (typeof currentSound === 'string' && currentSound) payload.sound = currentSound
            else delete payload.sound
            // The helper falls back to this sound itself when the custom
            // one fails to play; a JS retry after show-result never fired
            // because playback errors do not fail the show.
            if (typeof fallbackSound === 'string' && fallbackSound && fallbackSound !== currentSound) {
              payload.fallbackSound = fallbackSound
            } else delete payload.fallbackSound
            arm()
            try {
              await requestToast(payload)
            } catch (error) {
              if (signal.aborted) return
              // Retry once when it cannot lose the notification: approvals
              // (a duplicate banner dedupes through the decision routes).
              // An identity-registration failure may be per-appId, so the
              // retry uses the next stacking identity.
              if (attempt === 0 && onDecision) {
                stackIndex = (stackIndex + 1) % stackIds.length
                continue
              }
              throw error
            }
            // Only a delivered toast consumes a stacking identity.
            stackIndex = (stackIndex + 1) % stackIds.length
            sent = true
            return
          }
        }, Boolean(onDecision))
      } finally {
        if (!sent) for (const route of routes) route.release()
      }
    },
    dispose() {
      lifetime.abort()
      replies.dispose()
      const current = host
      host = undefined
      if (!current) return
      current.fail?.(lifetime.signal.reason)
      current.child.stdin.end()
      current.child.kill()
    },
  }
}
