import type { On } from 'claude-code'

import type { BgTask } from '../types'
import { beat } from './heartbeat'
import { MAX_TASKS, editLocal, editTasks } from './state'
import { clip, field, isArtifactWatch, str } from './util'

/** Prompt origins that are the person typing, not a notification or a peer. */
const PERSON = new Set(['composer', 'bridge', 'sdk'])

/** The first line the person wrote, past the tagged blocks the app puts around it. */
function firstLine(text: string): string {
  const plain = text.replace(/<([A-Za-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/g, ' ')
  const line = plain.split('\n').map(l => l.trim()).find(l => l !== '') ?? ''
  return clip(line, 60)
}

/**
 * The tasks a notification says have ended. A notice that carries a status
 * (`completed`, `failed`, `stopped`) is the task's last; one without is a
 * monitor's event, such as a phase of a longer run ending, and the task runs
 * on. Text with no notice blocks is read whole, as one.
 */
function endedTasks(text: string): Set<string> {
  const blocks = Array.from(text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g), m => m[1] ?? '')
  const ended = new Set<string>()
  for (const block of blocks.length > 0 ? blocks : [text]) {
    const status = (/<status>([^<]*)<\/status>/.exec(block)?.[1] ?? '').trim()
    if (!status || status === 'running' || status === 'pending') continue
    for (const m of block.matchAll(/<task-id>([^<]+)<\/task-id>/g)) ended.add((m[1] ?? '').trim())
  }
  return ended
}

/** Adds a task, or refreshes one already listed under its id. */
function withTask(list: readonly BgTask[], task: BgTask): BgTask[] {
  const rest = list.filter(t => t.id !== task.id)
  const known = list.find(t => t.id === task.id)
  return [...rest, { ...task, startedAt: known?.startedAt ?? task.startedAt }].slice(-MAX_TASKS)
}

/**
 * Follows this session's background work and the person's prompts: what the
 * record each heartbeat writes holds.
 */
export function trackActivity(on: On): void {
  // A shell sent to the background (run_in_background, or Ctrl+B) answers with
  // its task id; a stopped task leaves the list.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const tool = String(e.tool)
    if (tool === 'Bash' || tool === 'PowerShell') {
      const id = str(field(ran.result, 'backgroundTaskId'))
      if (id) {
        const label = str(field(e, 'description')) || str(field(e, 'command')) || tool
        const now = await $.clock.now()
        await editTasks($, list =>
          withTask(list, { id, kind: 'shell', label: clip(label, 200), startedAt: now }),
        )
        void beat($)
      }
    } else if (tool === 'TaskStop' || tool === 'KillShell') {
      const id =
        str(field(ran.result, 'task_id')) || str(field(e, 'task_id')) || str(field(e, 'shell_id'))
      if (id) {
        await editTasks($, list => list.filter(t => t.id !== id))
        void beat($)
      }
    }

    return ran
  }).catch(($, e, next) => next(e))

  // A finished background task reports back as a notification naming its id
  // and how it ended; a monitor's event names it too, but the task runs on. A
  // prompt the person sends names the session and dates its last use.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      const ended = endedTasks(e.text)
      if (ended.size > 0) {
        await editTasks($, list => list.filter(t => !ended.has(t.id)))
      }
    } else if (PERSON.has(e.origin.kind) && !e.isMeta) {
      const now = await $.clock.now()
      const title = e.command ? '' : firstLine(e.text)
      await editLocal($, l => ({ ...l, lastPromptAt: now, title: l.title || title }))
    }
    void beat($)

    return next(e)
  }).catch(($, e, next) => next(e))

  // At each turn's end the engine lists the background work still in flight:
  // the authority that settles anything a notification missed. Subagents come
  // from `$.agent.list()` instead; an artifact's comment watch is no work.
  on('classic.Stop', async ($, e, next) => {
    const inFlight = (e.background_tasks ?? []).filter(
      t => !/agent|teammate/i.test(t.type) && !isArtifactWatch(t.type, t.description),
    )
    const ids = new Set(inFlight.map(t => t.id))
    const now = await $.clock.now()
    await editTasks($, list => {
      let out = list.filter(t => ids.has(t.id))
      for (const t of inFlight) {
        if (!out.some(o => o.id === t.id)) {
          const label = t.description || t.command || t.name || t.type
          out = withTask(out, { id: t.id, kind: t.type, label: clip(label, 200), startedAt: now })
        }
      }
      return out
    })
    void beat($)

    return next(e)
  }).catch(($, e, next) => next(e))
}
