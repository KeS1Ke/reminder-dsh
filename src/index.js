import { excerpt } from './modules/popup/summary.js'
import Schema from '@deepseek-ai/schemastery'
import { attachReminder, sessionTitleOf } from './reminder.js'
import { Config as PopupConfig, createPopupModule } from './modules/popup/index.js'
import { attachApprovalNotifications } from './modules/popup/approval.js'
import { Config as TaskbarConfig, createTaskbarModule } from './modules/taskbar/index.js'

export const name = 'dsh-reminder'
export const inject = ['llm']
export const Config = Schema.object({
  taskbar: TaskbarConfig.default({}).description('任务栏完成角标模块'),
  popup: PopupConfig.default({}).description('Windows 系统通知模块'),
})

/** Mount both independently controlled modules behind one main-session completion observer. */
export function apply(ctx, config = Config({})) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  if (process.platform !== 'win32') {
    // Settings stay available; the client detects the missing sound /
    // session-open routes (404) and disables those entries instead of
    // offering uploads that can never take effect.
    ctx.logger(name).warn('Windows 提醒仅在 Windows 本机后端生效；设置入口仍可使用。')
    return
  }
  startReminderRuntime(ctx, config)
}

/** Share only completion detection; each module keeps its own configuration and lifecycle. */
export function startReminderRuntime(ctx, config, modules) {
  const logger = ctx.logger(name)
  modules ??= {
    taskbar: createTaskbarModule(config.taskbar, undefined, error => {
      logger.warn(`taskbar 提醒失败：${error instanceof Error ? error.message : String(error)}`)
    }),
    popup: createPopupModule(ctx, config.popup),
  }
  ctx.effect(() => () => { for (const module of Object.values(modules)) module.dispose() })
  ctx.on('loader/volatile-update', () => { for (const module of Object.values(modules)) module.update() })
  attachQuestions(ctx, modules.popup.notifyQuestion)
  if (modules.popup.notifyApproval) {
    ctx.inject(['approval', 'typertGateway'], scope => attachApprovalNotifications(scope, modules.popup.notifyApproval))
  }
  attachReminder(ctx, options => Promise.all(Object.entries(modules).map(async ([name, module]) => {
    try { await module.notify(options) }
    catch (error) {
      if (!options.signal.aborted) logger.warn(`${name} 提醒失败：${error instanceof Error ? error.message : String(error)}`)
    }
  })), error => logger.warn(`会话提醒失败：${error instanceof Error ? error.message : String(error)}`), config.popup.enabled)
}

// Observe the waterfall without claiming an answer. Only DSH can submit the form.
function attachQuestions(ctx, notify) {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  ctx.on('user-questions/request', (request, next) => {
    const answer = next()
    const session = request.agent?.session
    if (!session) return answer
    const pending = new AbortController()
    const signal = AbortSignal.any([pending.signal, lifetime.signal, ...(request.signal ? [request.signal] : [])])
    const finish = () => pending.abort()
    void Promise.resolve(answer).then(finish, finish)
    // Skip requests already handled synchronously by another answerer.
    setImmediate(async () => {
      if (signal.aborted) return
      try {
        const { questions } = request
        const count = questions.length > 1 ? `（共${questions.length} 个问题）` : ''
        await notify({
          sessionId: session.id, signal,
          title: sessionTitleOf(ctx, session) ?? 'DSH 等待你的回答',
          message: `待回答${count}：${excerpt(questions[0].question, 220)}`,
        })
      } catch (error) {
        if (!signal.aborted) ctx.logger(name).warn(`提问通知失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
    return answer
  }, { prepend: true })
}
