import { createUserMessage } from '@deepseek-ai/dsh-llm/message'
import { compactText, truncateMiddle, truncateText } from './modules/popup/summary.js'

const maxCompletedTextChars = 24_000

/** Bound retained final-answer text, keeping the head and closing caveats. */
function boundCompletedText(text) {
  return truncateMiddle(text, maxCompletedTextChars / 2)
}

/**
 * Read the current title text of one live session.
 * The title service returns an immutable snapshot, so only its `title` string is used.
 * Profiles without that bundle, or sessions without an accepted title yet, yield `undefined`.
 */
export function sessionTitleOf(ctx, session) {
  try {
    const title = ctx.reflect.get('sessionTitle')?.get(session)?.title
    if (typeof title !== 'string') return undefined
    const compact = compactText(title)
    return compact ? truncateText(compact, 200) : undefined
  } catch { return undefined }
}

/** Register live events only: restored history and initially idle agents do not notify. */
export function attachReminder(ctx, notify, reportError) {
  const activities = new WeakMap()
  const closedAgents = new WeakSet()
  // Session-lifetime controllers: notify() may resolve as soon as work is
  // submitted (taskbar badge), but the signal must stay abortable until
  // agent/disposed or plugin unload, so it is NOT tied to notify() settling.
  const sessions = new Map()
  let disposed = false
  const isMain = session => session.header.origin !== 'subagent'
    && !(session.header.delegationDepth > 0)

  ctx.on('agent/status', ({ agent, status }) => {
    const session = agent.session
    if (disposed || !isMain(session)) return
    if (status === 'running') {
      if (!activities.has(session)) activities.set(session, { completed: false, text: '' })
      return
    }
    if (status !== 'idle') return
    const activity = activities.get(session)
    activities.delete(session)
    if (!activity?.completed) return
    let controller = sessions.get(agent)
    if (!controller || controller.signal.aborted) {
      controller = new AbortController()
      sessions.set(agent, controller)
    }
    // Consume before launching the subprocess so repeated idle events cannot duplicate it.
    try {
      Promise.resolve(notify({
        sessionId: session.id, sessionTitle: sessionTitleOf(ctx, session), completedText: activity.text,
        route: agent.model?.current(), signal: controller.signal,
        onReply(text) {
          if (disposed || closedAgents.has(agent) || agent.session !== session) {
            throw new Error('原会话已关闭或切换，请回到 DSH 回复。')
          }
          return agent.followup(createUserMessage({
            content: [{ type: 'text', text }], source: { kind: 'user' },
          }))
        },
      })).catch(error => {
        if (!disposed && !controller.signal.aborted) reportError(error)
      })
    } catch (error) {
      reportError(error)
    }
  })

  ctx.on('session/event', (session, event) => {
    if (disposed) return
    const activity = activities.get(session)
    if (!activity) return
    if (event.type === 'turn/start') {
      activity.completed = false
      activity.text = ''
    }
    if (event.type === 'assistant/message') {
      const content = event.data.message.content
      // Keep only the final, uninterrupted user-visible answer; never reasoning/tool payloads.
      activity.text = event.data.interrupted || content.some(block => block.type === 'tool-call')
        ? '' : boundCompletedText(content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
    }
    if (event.type === 'turn/end') activity.completed = event.data.reason.kind === 'completed'
  })
  ctx.on('agent/error', ({ agent }) => activities.delete(agent.session))
  ctx.on('agent/disposed', ({ agent }) => {
    activities.delete(agent.session)
    closedAgents.add(agent)
    sessions.get(agent)?.abort()
    sessions.delete(agent)
  })
  ctx.effect(() => () => {
    disposed = true
    for (const controller of sessions.values()) controller.abort()
    sessions.clear()
  })
}
