import type { Register } from 'claude-code'

import { beat, beatNow, markEnded, tick } from './heartbeat'
import { trackLimit } from './limit'
import { resetNotices, setLabel, setNotify } from './notify'
import { trackQuota } from './quota'
import { setSkillList } from './skills'
import {
  TICK_MS,
  editLocal,
  readHidden,
  readQuota,
  readRemote,
  readSeen,
  readSkills,
  readSnapshot,
  writeShowHidden,
} from './state'
import { trackActivity } from './tracking'
import { PANE, TITLE, drawPane, isPaneFull, summaryText } from './view'

// session-monitor: a pane listing every Claude Code session on this machine
// that runs this mod, its state, and its background shells and subagents; and,
// while Remote Control is on, the cloud and other computers' sessions.
//
//   state.ts      constants, and the session's own values with their readers and writers
//   heartbeat.ts  the shared store: writing this session's record, reading all
//   tracking.ts   following background tasks and the person's prompts
//   limit.ts      noticing a turn the usage limit stopped
//   quota.ts      the Claude and agy quota the pane's quota section shows
//   remote.ts     the cloud and other computers' sessions, as ListAgents lists them
//   skills.ts     the person's listed skills that are installed here
//   notify.ts     telling Discord when this session wants the person
//   view.tsx      drawing the pane
//   util.ts       small helpers

/** The slash command that opens the pane. */
const COMMAND = 'session-monitor'

let timer: { cancel: () => void } | undefined

export const register: Register = (on, options) => {
  setNotify(options?.discordNotify !== false)
  setLabel(typeof options?.discordLabel === 'string' ? options.discordLabel : '')
  setSkillList(typeof options?.skillList === 'string' ? options.skillList : '')

  on('session.start', async ($, e, next) => {
    // A new conversation tells Discord nothing from before it.
    resetNotices()
    const now = await $.clock.now()
    await editLocal($, l => (l.startedAt ? l : { ...l, startedAt: now }))
    await $.command.register({
      name: COMMAND,
      description: '開啟 Sessions 面板：各 session 的狀態與背景程序',
    })

    // A tick a second moves the pane's countdown on; every fifth one beats.
    timer?.cancel()
    timer = $.clock.every(TICK_MS, () => void tick($))
    void beat($)

    // Unasked, only as the desktop app's small widget, never over a terminal.
    if (e.surface !== 'terminal') {
      void $.ui.open({ id: PANE, title: TITLE, placement: 'widget' })
    }

    return next(e)
  })

  // Opens the pane. The line it prints is for the person alone and goes in no
  // request, so the command costs the model nothing.
  on('command.run', { command: COMMAND }, async $ => {
    // The pane opens on the tracked sessions, not the hidden ones.
    await writeShowHidden($, false)
    // A widget stays a widget when opened again, and has no buttons: close it
    // first, so it opens anew in the full seat.
    if (!isPaneFull()) {
      await $.ui.close({ id: PANE }).catch(() => undefined)
    }
    const opened = await $.ui.open({ id: PANE, title: TITLE, focus: true })
    if (opened.isPlaced) {
      void beat($)
      return { text: '已開啟 Sessions 面板。', isTextDisplayOnly: true as const }
    }
    // No pane on this surface: the same picture as text, still unsent.
    await beatNow($)
    const text = summaryText(
      await readSnapshot($),
      await readHidden($),
      await readSeen($),
      await readQuota($),
      await readRemote($),
      await readSkills($),
    )

    return { text: `${text}\n(這個介面無法顯示面板)`, isTextDisplayOnly: true as const }
  })

  // Busy, waiting on the person, or idle.
  on('session.state', async ($, e, next) => {
    const now = await $.clock.now()
    await editLocal($, l => {
      // A turn that ran and stopped: done, unread until the person says so.
      const isEnd = l.status !== 'idle' && e.status === 'idle'
      // It answered the person if they sent a prompt since the turn before; a
      // turn a finished task's notice started did not, and waits on the rest.
      const isReply = l.lastPromptAt > (l.finishedAt ?? 0)
      return {
        ...l,
        status: e.status,
        waitingFor: e.waitingFor,
        finishedAt: isEnd ? now : l.finishedAt,
        repliedAt: isEnd && isReply ? now : l.repliedAt,
        // A turn starting: a hidden session that wakes up comes back to the list.
        turnStartedAt: l.status === 'idle' && e.status === 'busy' ? now : l.turnStartedAt,
      }
    })
    // The beat asks the engine for the state: only once this one stands.
    const out = await next(e)
    void beat($)

    return out
  })

  on('session.end', async ($, e, next) => {
    try {
      await markEnded($, e.sessionId)
      if (e.reason === 'clear') {
        // The process goes on as a new conversation under a new id.
        const now = await $.clock.now()
        await editLocal($, l => ({ ...l, title: '', startedAt: now, lastPromptAt: 0 }))
      }
    } catch {
      // Ending must stay fast; the record then simply goes quiet and is forgotten.
    }

    return next(e)
  })

  trackActivity(on)
  trackLimit(on)
  trackQuota(on)
  drawPane(on)
}
