import type { EngineInterface as Engine } from 'claude-code'

import type { SessionRecord } from '../types'
import { DISCORD_KEY, writeDiscordOn } from './state'
import { WAITING_FOR, baseName, clip, clockTime } from './util'

// Tells Discord, through the person's webhook, when this session wants them:
// a turn done, a question or a prompt waiting, the usage limit reached. Each
// session speaks for itself alone, so no message comes twice, and a turn a
// background task's notice started counts as done only when nothing else runs.

/** Where the webhook's address is kept, under the Claude config folder. */
const URL_FILE = 'discord_webhook.url'

/** Only a Discord webhook is ever sent to, whatever the file holds. */
const WEBHOOK = /^https:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+$/

let isOn = true
/** Whether this session tells Discord at all: the mod's `discordNotify` option. */
export function setNotify(on: boolean): void {
  isOn = on
}

/** Whether the mod's option lets this session tell Discord at all; off, the pane has no switch. */
export function isNotifyAllowed(): boolean {
  return isOn
}

/**
 * Whether the person has Discord told, as any session's pane last set it: on
 * unless turned off. Each session tells only its own news, so one switch,
 * shared, holds for all of them.
 */
export async function isDiscordOn($: Engine): Promise<boolean> {
  return (await $.store.get(DISCORD_KEY)) !== false
}

/** Turns Discord on or off for every session, and shows it in this pane at once. */
export async function setDiscordOn($: Engine, on: boolean): Promise<void> {
  await $.store.set(DISCORD_KEY, on)
  await writeDiscordOn($, on)
}

/** When the session started being watched; nothing from before is told. */
let floor: number | undefined
/** The finish and the limit last told, by when each happened. */
let toldDone = 0
let toldLimit = 0
/** What the session waited on at the last look: '' when it waited on nothing. */
let waitedOn = ''

/** Starts afresh: a new conversation, or a reloaded module. */
export function resetNotices(): void {
  floor = undefined
  toldDone = 0
  toldLimit = 0
}

/**
 * The messages this session's latest record calls for, each once. Decided at
 * once, with no wait, so beats that follow one another never tell one twice.
 */
export function noticesOf(r: SessionRecord): string[] {
  if (floor === undefined) {
    floor = r.lastSeen
    toldDone = floor
    toldLimit = floor
    waitedOn = r.status === 'waiting' ? r.waitingFor ?? 'waiting' : ''
    return []
  }
  const name = clip(r.title || baseName(r.cwd), 80)
  const out: string[] = []

  // Waiting: as it starts, and again when it waits on something else.
  const waits = r.status === 'waiting' ? r.waitingFor ?? 'waiting' : ''
  if (waits && waits !== waitedOn) {
    const why = WAITING_FOR[waits]
    out.push(`⏸️ Claude 正在等你回應：${name}${why ? `（${why}）` : ''}`)
  }
  waitedOn = waits

  if (r.status === 'idle') {
    const isLimited = r.limitedAt > 0 && r.limitedAt >= r.turnStartedAt
    const isWorking = r.tasks.length + r.agents.length > 0
    if (isLimited) {
      if (r.limitedAt > toldLimit) {
        toldLimit = r.limitedAt
        toldDone = Math.max(toldDone, r.finishedAt)
        const lifts = r.limitResetsAt > 0 ? `，${clockTime(r.limitResetsAt)} 恢復` : ''
        out.push(`⛔ Claude 用量額度用完：${name}${lifts}`)
      }
    } else if (r.finishedAt > toldDone) {
      // Each finish is judged once, as it ends. A reply to the person is told
      // at once: done, or, with background work still running, a reply whose
      // work runs on. A turn a task's notice started is told only when no
      // background work runs; otherwise the turn the last notice starts tells it.
      toldDone = r.finishedAt
      const isReply = r.repliedAt >= r.finishedAt
      if (isReply && isWorking) {
        const running = r.tasks.length + r.agents.length
        out.push(`⏳ Claude 回覆完成，背景還在跑：${name}（${running} 個背景程序）`)
      } else if (isReply || !isWorking) {
        out.push(`✅ Claude 任務完成：${name}`)
      }
    }
  }
  return isOn ? out : []
}

/**
 * Sends one message to the webhook on file; none there, or the pane's switch
 * off, nothing is sent. What happened while it was off is not told later.
 */
export async function sendNotice($: Engine, content: string): Promise<void> {
  try {
    if (!(await isDiscordOn($))) return
    const url = await webhookUrl($)
    if (!url) return
    await $.http.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // No @everyone or @someone from a session's title.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      timeoutMs: 10_000,
    })
  } catch {
    // Discord out of reach costs only this message.
  }
}

/** The webhook's address, read anew each time so a change to the file holds at once. */
async function webhookUrl($: Engine): Promise<string> {
  const config = await $.env.get('CLAUDE_CONFIG_DIR')
  const home = (await $.env.get('USERPROFILE')) || (await $.env.get('HOME'))
  const dir = config || (home ? `${home}/.claude` : '')
  if (!dir) return ''
  const text = await $.fs.read(`${dir}/${URL_FILE}`)
  const url = typeof text === 'string' ? text.trim() : ''
  return WEBHOOK.test(url) ? url : ''
}
