import type { EngineInterface as Engine, On, SessionRateLimit } from 'claude-code'

import type { Quota, QuotaLine, QuotaReading, QuotaWindow } from '../types'
import { windowsOf } from './limit'
import {
  AGY_EVERY_MS,
  AGY_QUOTA_KEY,
  AGY_RETRY_MS,
  CLAUDE_QUOTA_KEY,
  readQuota,
  writeQuota,
} from './state'
import { field, num, str } from './util'

// The pane's quota section: the Claude account's rate-limit windows and agy's
// model groups, kept in the shared store so every session's pane shows the same.
//
// Claude's figures come with every response, so they cost nothing: a session
// writes them when a window moves a whole point. agy's take running
// `agy usage`, so they are read every 15 minutes, by one session alone: the
// first whose beat finds them due claims the read in the store.

/** How long `agy usage` may take before it counts as failed. */
const AGY_TIMEOUT_MS = 60_000

/** What a failed agy read leaves in the pane. */
const AGY_FAILED = '讀不到 agy 額度'

/**
 * agy's model groups by the name `agy usage` gives them. The Claude group
 * still says "and GPT", though agy offers no GPT model any more.
 */
const AGY_GROUPS: Readonly<Record<string, string>> = {
  'gemini models': 'agy Gemini',
  'claude and gpt models': 'agy Claude',
}

/** Names an earlier version stored, as the pane says them now. */
const RENAMED: Readonly<Record<string, string>> = { 'agy Claude/GPT': 'agy Claude' }

/** Whether this process is running `agy usage` now. */
let agyInFlight = false

/** The account's windows as one row; none when the engine has no reading. */
export function claudeLines(windows: readonly SessionRateLimit[]): QuotaLine[] {
  const pick = (kind: string): QuotaWindow | undefined => {
    const w = windows.find(x => x.kind === kind)
    return w ? { used: w.percentUsed, resetsAt: Date.parse(w.resetsAt ?? '') || 0 } : undefined
  }
  const fiveHour = pick('five_hour')
  const week = pick('seven_day')
  if (!fiveHour && !week) return []
  return [{ source: 'claude', name: 'Claude', ...(fiveHour ? { fiveHour } : {}), ...(week ? { week } : {}) }]
}

/**
 * agy's groups from what `agy usage` printed: one line per group and window,
 * tab-separated, `Gemini Models  Weekly Limit Remaining  33%  2026-12-13T06:26:58Z`.
 * agy counts what is left; the pane counts what is used, as Claude's does.
 */
export function agyLines(stdout: string): QuotaLine[] {
  const byGroup = new Map<string, QuotaLine>()
  for (const raw of stdout.split(/\r?\n/)) {
    const cells = raw
      .split(/\t| {2,}/)
      .map(c => c.trim())
      .filter(Boolean)
    const [group = '', what = '', share = '', resets = ''] = cells
    const value = share.endsWith('%') ? Number(share.slice(0, -1)) : NaN
    const kind = /week/i.test(what) ? 'week' : /five|5\s*h/i.test(what) ? 'fiveHour' : undefined
    if (!group || !kind || !Number.isFinite(value)) continue
    const used = /remaining|left/i.test(what) ? 100 - value : value
    const key = group.toLowerCase()
    const line = byGroup.get(key) ?? {
      source: 'agy' as const,
      name: AGY_GROUPS[key] ?? `agy ${group.replace(/\s+models?$/i, '')}`,
    }
    line[kind] = { used: Math.min(100, Math.max(0, used)), resetsAt: Date.parse(resets) || 0 }
    byGroup.set(key, line)
  }
  return [...byGroup.values()]
}

/** Notes the account's windows as each response reports them, when one moved. */
export function trackQuota(on: On): void {
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) {
      const lines = claudeLines(e.rateLimits)
      if (lines.length > 0) {
        const reading: QuotaReading = { lines, readAt: await $.clock.now() }
        await $.store.set(CLAUDE_QUOTA_KEY, reading)
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))
}

/**
 * Follows the quota in the shared store, for the pane, at each beat. Fills in
 * Claude's from this session's last response while no session has; starts the
 * agy read once it is due.
 */
export async function syncQuota($: Engine, now: number): Promise<void> {
  let claude = readingOf(await $.store.get(CLAUDE_QUOTA_KEY))
  if (!claude) {
    const lines = claudeLines(await windowsOf($))
    if (lines.length > 0) {
      claude = { lines, readAt: now }
      // Only while no session has written one.
      await $.store.set(CLAUDE_QUOTA_KEY, claude, { ifVersion: 0 })
    }
  }
  const held = await $.store.get(AGY_QUOTA_KEY, { isVersioned: true })
  const agy = readingOf(held.value)
  if (!agyInFlight && now >= (agy?.retryAt ?? 0)) void readAgy($, now, agy, held.version)
  await mirror($, { ...(claude ? { claude } : {}), ...(agy ? { agy } : {}) })
}

/** Puts the quota where the pane reads it; unchanged, no redraw. */
async function mirror($: Engine, next: Quota): Promise<void> {
  if (JSON.stringify(next) !== JSON.stringify(await readQuota($))) await writeQuota($, next)
}

/**
 * Runs `agy usage` once, if this session claims the read: the claim moves the
 * next try out a few minutes, so the other sessions wait on this one, and try
 * again themselves only if it never finishes.
 */
async function readAgy(
  $: Engine,
  now: number,
  prev: QuotaReading | undefined,
  version: number,
): Promise<void> {
  agyInFlight = true
  try {
    const claim: QuotaReading = {
      lines: prev?.lines ?? [],
      readAt: prev?.readAt ?? 0,
      retryAt: now + AGY_RETRY_MS,
      ...(prev?.error ? { error: prev.error } : {}),
    }
    const { isSet } = await $.store.set(AGY_QUOTA_KEY, claim, { ifVersion: version })
    if (!isSet) return
    let lines: QuotaLine[] = []
    try {
      lines = agyLines(await runAgy($))
    } catch {
      // Not installed, not signed in, or too slow: said in the pane, tried again soon.
    }
    const done = await $.clock.now()
    const reading: QuotaReading =
      lines.length > 0
        ? { lines, readAt: done, retryAt: done + AGY_EVERY_MS }
        : { ...claim, retryAt: done + AGY_RETRY_MS, error: AGY_FAILED }
    await $.store.set(AGY_QUOTA_KEY, reading)
    await mirror($, { ...(await readQuota($)), agy: reading })
  } catch {
    // The claim stands; another session, or this one, tries again once it lapses.
  } finally {
    agyInFlight = false
  }
}

/** What `agy usage` printed; rejects when it cannot run or fails. */
async function runAgy($: Engine): Promise<string> {
  const quiet = await quietOf($)
  const run = async (exe: string) => {
    const argv = quiet ? [quiet, exe, 'usage'] : [exe, 'usage']
    const ran = await $.process.run(argv, { timeoutMs: AGY_TIMEOUT_MS }).catch((e: unknown) => {
      // The launcher itself gone (an antivirus took it, say): looked for anew next time.
      if (quiet) quietExe = undefined
      throw e
    })
    if (quiet && ran.exitCode === NOT_STARTED) throw new Error(`${exe} not found`)
    return ran
  }
  let result
  try {
    result = await run('agy')
  } catch {
    // Not on the app's PATH: where agy installs itself on Windows.
    const base = await $.env.get('LOCALAPPDATA')
    if (!base) throw new Error('agy not found')
    result = await run(`${base}\\agy\\bin\\agy.exe`)
  }
  if (result.exitCode !== 0) throw new Error(`agy usage exited ${result.exitCode}`)
  return result.stdout
}

// ---------------------------------------------------------------- running agy with no window

/**
 * The launcher's version, in its file's name: a change to `tools/quiet.cs`
 * raises it, so every machine builds the new one.
 */
const QUIET_VERSION = 1

/** What the launcher answers for a program it could not start. */
const NOT_STARTED = 127

/** How long building the launcher may take. */
const BUILD_TIMEOUT_MS = 60_000

/** The launcher, once this module has looked for it or built it; `undefined` before. */
let quietExe: Promise<string | undefined> | undefined

/**
 * On Windows, the launcher that runs agy with no console window, or
 * `undefined` where there is none (not Windows, no C# compiler), and agy runs
 * as it is.
 *
 * The desktop app's engine has no console of its own, so Windows opens a
 * console window for each console program it starts, and agy flashes one up.
 * The launcher is a windowless program that starts agy with no window and
 * passes its output on. It is built once, from the source the mod ships, by
 * the C# compiler every Windows has, into the mod's data folder; building it
 * opens the compiler's window that once. A build that fails is not tried
 * again until the module reloads.
 */
function quietOf($: Engine): Promise<string | undefined> {
  quietExe ??= buildQuiet($).catch(() => undefined)
  return quietExe
}

async function buildQuiet($: Engine): Promise<string | undefined> {
  const windir = (await $.env.get('WINDIR')) || (await $.env.get('SystemRoot'))
  if (!windir) return undefined
  const data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!data) return undefined
  const exe = `${data}\\quiet-${QUIET_VERSION}.exe`
  if (await isFile($, exe)) return exe
  const source = `${$.plugin.root}\\tools\\quiet.cs`
  for (const framework of ['Framework64', 'Framework']) {
    const csc = `${windir}\\Microsoft.NET\\${framework}\\v4.0.30319\\csc.exe`
    if (!(await isFile($, csc))) continue
    const built = await $.process.run(
      [csc, '/nologo', '/target:winexe', '/optimize+', `/out:${exe}`, source],
      { timeoutMs: BUILD_TIMEOUT_MS },
    )
    if (built.exitCode === 0 && (await isFile($, exe))) return exe
  }
  return undefined
}

async function isFile($: Engine, path: string): Promise<boolean> {
  return $.fs.stat(path).then(
    s => s.kind === 'file',
    () => false,
  )
}

// ---------------------------------------------------------------- reading the store

/** A reading another session wrote, which may be another version's, or `undefined`. */
function readingOf(value: unknown): QuotaReading | undefined {
  const lines = field(value, 'lines')
  if (!Array.isArray(lines)) return undefined
  const retryAt = num(field(value, 'retryAt'))
  const error = str(field(value, 'error'))
  return {
    lines: lines.flatMap(lineOf),
    readAt: num(field(value, 'readAt')),
    ...(retryAt ? { retryAt } : {}),
    ...(error ? { error } : {}),
  }
}

function lineOf(value: unknown): QuotaLine[] {
  const stored = str(field(value, 'name'))
  if (!stored) return []
  // An earlier version's reading stands until agy is next read, up to 15 minutes.
  const name = RENAMED[stored] ?? stored
  const fiveHour = windowOf(field(value, 'fiveHour'))
  const week = windowOf(field(value, 'week'))
  return [
    {
      source: field(value, 'source') === 'agy' ? 'agy' : 'claude',
      name,
      ...(fiveHour ? { fiveHour } : {}),
      ...(week ? { week } : {}),
    },
  ]
}

function windowOf(value: unknown): QuotaWindow | undefined {
  const used = field(value, 'used')
  if (typeof used !== 'number' || !Number.isFinite(used)) return undefined
  return { used, resetsAt: num(field(value, 'resetsAt')) }
}
