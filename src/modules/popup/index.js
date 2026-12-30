import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { createWindowsToast } from './toast.js'
import { summarizeCompletion } from './summary.js'
import { createReminderQueue } from './queue.js'
import { createSessionOpenRequests } from './open.js'
import { customSoundPath, maxSoundBytes, removeCustomSound, saveCustomSound } from './sound.js'
import { readBodyLimited } from '../../native-helper.js'

const defaultSound = fileURLToPath(new URL('../../../assets/ding.wav', import.meta.url))

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('启用 Windows 完成、提问和审批通知').volatile(),
  durationSeconds: Schema.number().min(1).max(300).step(1).default(10)
    .description('连续提交系统通知的最短间隔（秒）').volatile(),
  showSummary: Schema.boolean().default(true)
    .description('在通知正文中显示压缩到 3 行的任务总结；关闭后只显示会话标题').volatile(),
  soundEnabled: Schema.boolean().default(true)
    .description('弹窗出现时播放提示音。默认约 1 秒叮声，可改用不超过 5 秒的自定义音效').volatile(),
  title: Schema.string().default('DSH 任务完成').description('无法取得会话标题时的通知标题'),
  message: Schema.string().default('主会话已完成本轮任务。').description('没有最终文字回复时的备用提示'),
  summaryMaxChars: Schema.number().min(20).max(60).step(1).default(60)
    .description('AI 总结最大字符数；通知正文按 3 行预算展示，最多 60 字'),
  summaryTimeoutSeconds: Schema.number().min(1).max(60).step(1).default(15).description('AI 总结超时秒数'),
})

function currentSound(config) {
  if (!config.soundEnabled.get()) return {}
  const custom = customSoundPath()
  // A custom sound that fails validation already fell back inside
  // customSoundPath; if playback still fails, the helper itself falls
  // back to the default ding rather than going silent.
  return custom ? { sound: custom, fallbackSound: defaultSound } : { sound: defaultSound }
}

/**
 * Read an upload body with the size cap enforced before buffering whenever
 * the transport allows it: a declared content-length over the cap is
 * rejected unread, and a readable stream is cancelled as soon as it exceeds
 * the cap. (The route is registered as buffered, so a host that pre-buffers
 * without content-length can only be capped after the fact.)
 */
export function readLimitedBody(request, limit = maxSoundBytes) {
  return readBodyLimited(request, limit, undefined, '音效文件过大或为空')
}

/** Owner-only routes for the optional toast sound and focused session-open handoff. */
function attachRoutes(ctx, requests, logger) {
  const cleanups = new Set()
  const cleanup = () => {
    for (const dispose of [...cleanups].reverse()) {
      cleanups.delete(dispose)
      dispose()
    }
  }
  const fiber = ctx.inject(['connection'], scope => {
    const routes = [
      ['会话跳转路由', {
        path: '/api/reminder-dsh/session-open', methods: ['GET'], requestBody: 'buffered',
        async fetch(request) {
          const acknowledgedId = new URL(request.url).searchParams.get('ack')
          const open = await requests.take(acknowledgedId, request.signal)
          const headers = { 'cache-control': 'no-store' }
          if (open?.busy) return new Response(null, { status: 429, headers })
          return open ? Response.json(open, { headers }) : new Response(null, { status: 204, headers })
        },
      }],
      ['提示音上传', {
        path: '/api/reminder-dsh/sound', methods: ['GET', 'POST', 'DELETE'], requestBody: 'buffered',
        async fetch(request) {
          const headers = { 'cache-control': 'no-store' }
          if (request.method === 'GET') return Response.json({ custom: Boolean(customSoundPath()) }, { headers })
          if (request.method === 'DELETE') {
            try {
              removeCustomSound()
              return new Response(null, { status: 204, headers })
            } catch (error) {
              const message = error instanceof Error ? error.message : '音效未删除'
              return Response.json({ error: message }, { status: 400, headers })
            }
          }
          try {
            const name = new URL(request.url).searchParams.get('name') ?? ''
            saveCustomSound(name, await readLimitedBody(request))
            return Response.json({ custom: true }, { headers })
          } catch (error) {
            const message = error instanceof Error ? error.message : '音效未保存'
            return Response.json({ error: message }, { status: 400, headers })
          }
        },
      }],
    ]
    for (const [label, route] of routes) {
      try {
        cleanups.add(scope.connection.fetch.register(route))
      } catch (error) {
        logger.warn(`${label}不可用：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return cleanup
  })
  return () => {
    cleanup()
    fiber.dispose()
  }
}

/** Keep the popup configuration key for existing profiles. */
export function createPopupModule(ctx, config, notifier) {
  const logger = ctx.logger('reminder-popup')
  notifier ??= createWindowsToast(config, undefined, undefined, { logger })
  let interactions = new AbortController()
  let summaries = new AbortController()
  const opens = createSessionOpenRequests()
  const openOf = options => options.sessionId
    ? () => opens.request(options.sessionId)
    : undefined
  const queue = createReminderQueue({
    enabled: config.enabled.get(), intervalSeconds: config.durationSeconds.get(),
    prepare: async options => {
      const resolveTitle = async () => await options.pendingTitle || options.sessionTitle || config.title
      if (!config.showSummary.get()) return { title: await resolveTitle(), message: '' }
      const generation = summaries.signal
      const signal = AbortSignal.any([generation, options.signal])
      try {
        const message = await summarizeCompletion(ctx.llm, config, { ...options, signal }, error => {
          logger.warn(`AI 任务总结失败：${error instanceof Error ? error.message : String(error)}`)
        })
        return { title: await resolveTitle(), message, generation }
      } catch (error) {
        if (!generation.aborted) throw error
        return { title: await resolveTitle(), message: '' }
      }
    },
    show: ({ generation, ...options }) => notifier.notify({
      ...options, message: generation?.aborted || !config.showSummary.get() ? '' : options.message,
      summarySignal: generation, onOpen: openOf(options), ...currentSound(config),
    }),
  })
  const disposeRoutes = attachRoutes(ctx, opens, logger)
  return {
    notify: options => queue.enqueue(options),
    notifyQuestion(options) {
      if (!config.enabled.get()) return
      const signal = AbortSignal.any([options.signal, interactions.signal])
      return notifier.notify({ ...options, signal, ...currentSound(config), onOpen: openOf(options) })
    },
    notifyApproval(options) {
      if (!config.enabled.get()) return
      const signal = AbortSignal.any([options.signal, interactions.signal])
      return notifier.notify({ ...options, signal, ...currentSound(config), onOpen: openOf(options), onDecision(outcome) {
        signal.throwIfAborted()
        return options.onDecision(outcome)
      } })
    },
    update() {
      if (!config.showSummary.get()) summaries.abort()
      else if (summaries.signal.aborted) summaries = new AbortController()
      queue.setEnabled(config.enabled.get())
      queue.setIntervalSeconds(config.durationSeconds.get())
      if (!config.enabled.get()) interactions.abort()
      else if (interactions.signal.aborted) interactions = new AbortController()
    },
    dispose() { disposeRoutes(); queue.dispose(); interactions.abort(); opens.dispose(); notifier.dispose() },
  }
}
