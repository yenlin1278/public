import type { EngineInterface as Engine, On, SessionRateLimit } from 'claude-code'

import { beat } from './heartbeat'
import { editLocal } from './state'

/**
 * When the account's usage limit lifts, if a rate-limit window is used up:
 * the latest reset among those full (0 when none says), else undefined.
 */
export function limitResetOf(windows: readonly SessionRateLimit[]): number | undefined {
  const full = windows.filter(w => w.percentUsed >= 100)
  if (full.length === 0) return undefined
  const resets = full.map(w => Date.parse(w.resetsAt ?? '')).filter(ms => Number.isFinite(ms))
  return resets.length > 0 ? Math.max(...resets) : 0
}

/** Notes that this session's turn just stopped on the usage limit, and when it lifts. */
async function noteLimit($: Engine, resetsAt: number): Promise<void> {
  const now = await $.clock.now()
  await editLocal($, l => ({ ...l, limitedAt: now, limitResetsAt: resetsAt }))
  void beat($)
}

/** The windows the last response reported; none when the engine cannot say. */
export async function windowsOf($: Engine): Promise<SessionRateLimit[]> {
  try {
    return (await $.session.usage()).rateLimits
  } catch {
    return []
  }
}

/**
 * Follows turns the usage limit stops. A main-loop turn that ends on an API
 * error while a rate-limit window is used up stopped on the limit; so did one
 * whose failure the engine classifies as a rate limit. The next turn to start
 * clears it.
 */
export function trackLimit(on: On): void {
  on('turn.complete', async ($, e, next) => {
    if (e.reason === 'error' && e.agentId === undefined) {
      const resetsAt = limitResetOf(await windowsOf($))
      if (resetsAt !== undefined) await noteLimit($, resetsAt)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.StopFailure', async ($, e, next) => {
    if (e.error === 'rate_limit') {
      await noteLimit($, limitResetOf(await windowsOf($)) ?? 0)
    }

    return next(e)
  }).catch(($, e, next) => next(e))
}
