import type {
  EngineInterface as Engine,
  On,
  ProcessRunInit,
  ProcessRunResult,
  SessionRateLimit,
} from 'claude-code'

import type { ColabReading, Quota, QuotaLine, QuotaReading, QuotaWindow } from '../types'
import { windowsOf } from './limit'
import {
  AGY_EVERY_MS,
  AGY_QUOTA_KEY,
  AGY_RETRY_MS,
  CLAUDE_QUOTA_KEY,
  COLAB_MISSING_RETRY_MS,
  COLAB_QUOTA_KEY,
  readQuota,
  writeQuota,
} from './state'
import { field, num, str } from './util'

// The pane's quota sections: the Claude account's rate-limit windows, agy's
// model groups and the Colab account's compute units, kept in the shared store
// so every session's pane shows the same.
//
// Claude's figures come with every response, so they cost nothing: a session
// writes them when a window moves a whole point. agy's take running
// `agy usage`, and Colab's `colab usage`: the two are read together, on one
// schedule, every 15 minutes, by one session alone: the first whose beat
// finds them due claims the read in the store.

/** How long `agy usage` may take before it counts as failed. */
const AGY_TIMEOUT_MS = 60_000

/**
 * agy's environment for a quota read. Left on, agy's auto-updater starts a
 * background update process when its last check is 15 minutes old, as it is at
 * nearly every read; that process runs `agy --version` in a console of its
 * own, which flashes a window up whatever started agy. A read only looks, so
 * it checks for no update: agy still updates itself when run any other way.
 * agy takes `true` here, not `1`.
 */
const AGY_ENV: Readonly<Record<string, string>> = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }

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

/** Whether this process is running `agy usage` and `colab usage` now. */
let readsInFlight = false

/** How long `colab usage` may take, WSL starting up included, before it counts as failed. */
const COLAB_TIMEOUT_MS = 90_000

/**
 * The shell line that prints the Colab account's compute units. colab installs
 * itself in ~/.local/bin, which a shell that is not a login shell leaves off
 * its PATH. Its input is closed, so a sign-in gone stale fails at once instead
 * of waiting for a code. No double quotes: on Windows the line is quoted again
 * by the launcher and read back by wsl.exe.
 */
export const COLAB_SCRIPT = 'export PATH=$HOME/.local/bin:$PATH; exec colab usage </dev/null'

/** What a failed Colab read leaves in the pane. */
const COLAB_FAILED = '讀不到 Colab 額度'
/** What the pane says when colab asks to be signed in again. */
const COLAB_SIGN_IN = '需要重新登入 Colab'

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

/**
 * The Colab account's figures from what `colab usage` printed, or `undefined`
 * when it gave no balance:
 * `Current balance: 200.00 compute units`, `Usage rate: 0.00/hr`, `Active assignments: 0`.
 */
export function colabUsageOf(
  stdout: string,
): Pick<ColabReading, 'balance' | 'perHour' | 'active'> | undefined {
  // Plain text when piped, but a color code would not hide a figure.
  const text = stdout.replace(/\x1b\[[0-9;]*m/g, '')
  const figure = (pattern: RegExp): number => {
    const match = pattern.exec(text)
    return match?.[1] ? Number(match[1].replace(/,/g, '')) : NaN
  }
  const balance = figure(/balance:\s*([\d.,]+)/i)
  if (!Number.isFinite(balance)) return undefined
  const perHour = figure(/usage rate:\s*([\d.,]+)/i)
  const active = figure(/active assignments:\s*(\d+)/i)
  return {
    balance,
    ...(Number.isFinite(perHour) ? { perHour } : {}),
    ...(Number.isFinite(active) ? { active } : {}),
  }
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
 * agy and Colab reads, together, once they are due.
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
  const colab = colabReadingOf(await $.store.get(COLAB_QUOTA_KEY))
  // agy's reading holds the one schedule both reads follow.
  if (!readsInFlight && now >= (agy?.retryAt ?? 0)) {
    void readAgyAndColab($, now, agy, held.version, colab)
  }
  await mirror($, {
    ...(claude ? { claude } : {}),
    ...(agy ? { agy } : {}),
    ...(colab ? { colab } : {}),
  })
}

/** Puts the quota where the pane reads it; unchanged, no redraw. */
async function mirror($: Engine, next: Quota): Promise<void> {
  if (JSON.stringify(next) !== JSON.stringify(await readQuota($))) await writeQuota($, next)
}

/**
 * Runs `agy usage` and `colab usage` together, once, if this session claims
 * the read, so both sections are brought up to date at the same moment. One
 * schedule serves both, kept in agy's reading: the claim moves the next try
 * out a few minutes, so the other sessions wait on this one, and try again
 * themselves only if it never finishes; once read, the next is 15 minutes on,
 * or 5 when agy failed. A machine where colab has never answered is asked
 * again only at the first read due an hour on.
 */
async function readAgyAndColab(
  $: Engine,
  now: number,
  prev: QuotaReading | undefined,
  version: number,
  colabPrev: ColabReading | undefined,
): Promise<void> {
  readsInFlight = true
  try {
    const claim: QuotaReading = {
      lines: prev?.lines ?? [],
      readAt: prev?.readAt ?? 0,
      retryAt: now + AGY_RETRY_MS,
      ...(prev?.error ? { error: prev.error } : {}),
    }
    const { isSet } = await $.store.set(AGY_QUOTA_KEY, claim, { ifVersion: version })
    if (!isSet) return
    const isColabDue = !colabPrev?.isMissing || now >= (colabPrev.retryAt ?? 0)
    const [lines, colabRan] = await Promise.all([
      // Not installed, not signed in, or too slow: said in the pane, tried again soon.
      runAgy($).then(agyLines, (): QuotaLine[] => []),
      // Undefined when it could not start: no WSL, no colab, or too slow.
      isColabDue ? runColab($).catch(() => undefined) : undefined,
    ])
    const done = await $.clock.now()
    const agy: QuotaReading =
      lines.length > 0
        ? { lines, readAt: done, retryAt: done + AGY_EVERY_MS }
        : { ...claim, retryAt: done + AGY_RETRY_MS, error: AGY_FAILED }
    await $.store.set(AGY_QUOTA_KEY, agy)
    const colab = isColabDue ? colabAfter(colabPrev, colabRan, done) : undefined
    if (colab) await $.store.set(COLAB_QUOTA_KEY, colab)
    await mirror($, { ...(await readQuota($)), agy, ...(colab ? { colab } : {}) })
  } catch {
    // The claim stands; another session, or this one, tries again once it lapses.
  } finally {
    readsInFlight = false
  }
}

/** What `agy usage` printed; rejects when it cannot run or fails. */
async function runAgy($: Engine): Promise<string> {
  const run = (exe: string) =>
    runQuietly($, [exe, 'usage'], { timeoutMs: AGY_TIMEOUT_MS, env: AGY_ENV })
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

/**
 * What a `colab usage` run leaves in the store, from how it `ran` (undefined
 * when it could not start) and the reading before it:
 * - the figures, when colab gave a balance;
 * - the last figures and why this try failed, once colab has answered here before;
 * - otherwise `isMissing`, and the pane leaves the section out: a machine
 *   without colab, or without WSL on Windows, is asked again only after an hour.
 * A sign-in gone stale is said as such, whether or not colab answered before.
 */
function colabAfter(
  prev: ColabReading | undefined,
  ran: ProcessRunResult | undefined,
  done: number,
): ColabReading {
  const usage = ran?.exitCode === 0 ? colabUsageOf(ran.stdout) : undefined
  if (usage) return { ...usage, readAt: done }
  const kept: ColabReading = {
    ...(prev?.balance !== undefined ? { balance: prev.balance } : {}),
    ...(prev?.perHour !== undefined ? { perHour: prev.perHour } : {}),
    ...(prev?.active !== undefined ? { active: prev.active } : {}),
    readAt: prev?.readAt ?? 0,
  }
  if (ran && /authorize colab-cli/i.test(`${ran.stdout}\n${ran.stderr}`)) {
    return { ...kept, error: COLAB_SIGN_IN }
  }
  if (kept.readAt > 0) return { ...kept, error: COLAB_FAILED }
  return { readAt: 0, retryAt: done + COLAB_MISSING_RETRY_MS, isMissing: true }
}

/**
 * `colab usage` as it ran, any exit code; rejects when it cannot start. colab
 * runs on Linux and macOS alone, so on Windows it runs in WSL's default distro.
 */
async function runColab($: Engine): Promise<ProcessRunResult> {
  const windir = (await $.env.get('WINDIR')) || (await $.env.get('SystemRoot'))
  const argv = windir
    ? [`${windir}\\System32\\wsl.exe`, '--exec', 'sh', '-c', COLAB_SCRIPT]
    : ['sh', '-c', COLAB_SCRIPT]
  return runQuietly($, argv, { timeoutMs: COLAB_TIMEOUT_MS, stdin: '' })
}

/**
 * Runs a console program through the windowless launcher where there is one,
 * else as it is; resolves as `$.process.run` does, and rejects when the
 * program cannot start.
 */
async function runQuietly(
  $: Engine,
  argv: readonly string[],
  init: ProcessRunInit,
): Promise<ProcessRunResult> {
  const quiet = await quietOf($)
  const ran = await $.process.run(quiet ? [quiet, ...argv] : argv, init).catch((e: unknown) => {
    // The launcher itself gone (an antivirus took it, say): looked for anew next time.
    if (quiet) quietExe = undefined
    throw e
  })
  if (quiet && ran.exitCode === NOT_STARTED) throw new Error(`${argv[0]} not found`)
  return ran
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

/** A Colab reading another session wrote, which may be another version's, or `undefined`. */
function colabReadingOf(value: unknown): ColabReading | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const figure = (k: string): number | undefined => {
    const v = field(value, k)
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined
  }
  const balance = figure('balance')
  const perHour = figure('perHour')
  const active = figure('active')
  const retryAt = num(field(value, 'retryAt'))
  const error = str(field(value, 'error'))
  return {
    ...(balance !== undefined ? { balance } : {}),
    ...(perHour !== undefined ? { perHour } : {}),
    ...(active !== undefined ? { active } : {}),
    readAt: num(field(value, 'readAt')),
    ...(retryAt ? { retryAt } : {}),
    ...(error ? { error } : {}),
    ...(field(value, 'isMissing') === true ? { isMissing: true as const } : {}),
  }
}
