import type { EngineInterface as Engine } from 'claude-code'

import type { MissingSession, RemoteReading, RemoteSession } from '../types'
import {
  REMOTE_CLAIM_MS,
  REMOTE_DENIED_BACKOFF_MS,
  REMOTE_EVERY_MS,
  REMOTE_GONE_MS,
  REMOTE_KEY,
  REMOTE_OFF_BACKOFF_MS,
  REMOTE_RETRY_MS,
  REMOTE_STALE_MS,
  readRemote,
  writeRemote,
} from './state'
import { clip, field, num, str } from './util'

// The cloud sessions (Claude Code on the web) and the Remote Control sessions
// of other computers. They run no copy of this mod here, so they write no
// record to the shared store: the ListAgents tool lists them instead, and only
// while Remote Control is on in the session that calls it. One session lists
// them every 30 seconds, as agy's quota is read: the first whose beat finds
// the listing due claims it in the store, and the others read what it wrote.
// A session where Remote Control is off leaves the listing to the others for
// a while, so one that has it on gets to it.

/** How the pane groups a state the tool names. */
export type RemotePhase = 'waiting' | 'busy' | 'idle' | 'offline' | 'other'

/** The state a ListAgents status means, as far as its word says. */
export function remotePhase(status: string): RemotePhase {
  const s = status.toLowerCase()
  if (/offline|disconnect/.test(s)) return 'offline'
  if (/wait|input|approv|permission|action|question|blocked/.test(s)) return 'waiting'
  if (/busy|work|run|active|progress|think|stream/.test(s)) return 'busy'
  if (/idle|ready/.test(s)) return 'idle'
  return 'other'
}

/**
 * Whether a session elsewhere is at something that wants the person's eye: it
 * runs, or waits for them. Any other, offline included, can be hidden, and a
 * hidden one comes back once it is active again.
 */
export function isRemoteActive(status: string): boolean {
  const phase = remotePhase(status)
  return phase === 'waiting' || phase === 'busy'
}

/** One row a ListAgents result lists off this machine, before the store's times are added. */
type Listed = Omit<RemoteSession, 'since' | 'finishedAt'>

/** Where a row of the tool's runs, by the word it labels the row with. */
function kindOf(label: string): RemoteSession['kind'] | undefined {
  if (/cloud/i.test(label)) return 'cloud'
  if (/remote|bridge/i.test(label)) return 'remote'
  return undefined
}

/**
 * The sessions a ListAgents result lists in the cloud or on other computers,
 * and whether Remote Control is off in the session that called it; `undefined`
 * for a result this version can't read. Its rows, where it has them, else the
 * lines of its listing: `  Name [1a2b3c]  ·  cloud  ·  idle`. Subagents,
 * teammates and this machine's other sessions are left out: those the store
 * already holds. So is a Remote Control session that names this computer.
 */
export function remoteListingOf(
  result: unknown,
  host: string,
): { sessions: Listed[]; isOff: boolean } | undefined {
  const listing = str(field(result, 'listing'))
  const sections = field(result, 'sections')
  if (!listing && !Array.isArray(sections)) return undefined
  const notes = field(result, 'notes')
  const said = [
    listing,
    ...(Array.isArray(notes) ? notes.map(n => `${str(field(n, 'kind'))} ${str(field(n, 'text'))}`) : []),
  ]
  const isOff = said.some(t => /remote control is off/i.test(t))
  const fromRows = Array.isArray(sections) ? sections.flatMap(sectionRows) : []
  const rows = fromRows.length > 0 ? fromRows : listing.split(/\r?\n/).flatMap(lineRow)
  const here = host.trim().toLowerCase()
  const sessions = rows.filter(
    r => !(here && r.kind === 'remote' && /\bon\s+(\S+)\s*$/i.exec(r.name)?.[1]?.toLowerCase() === here),
  )
  // One row per session, should the tool list one twice.
  const seen = new Set<string>()
  return { sessions: sessions.filter(s => !seen.has(s.id) && seen.add(s.id)), isOff }
}

function sectionRows(section: unknown): Listed[] {
  const rows = field(section, 'rows')
  if (!Array.isArray(rows)) return []
  const sectionKind = str(field(section, 'kind'))
  return rows.flatMap((row): Listed[] => {
    const type = str(field(row, 'type'))
    // A row's own label decides; only a row with none takes its section's.
    const kind = type ? kindOf(type) : kindOf(sectionKind)
    const name = clip(str(field(row, 'name')), 160)
    if (!kind || !name) return []
    const id = str(field(row, 'id')) || str(field(row, 'ref')) || name
    return [{ id, name, kind, status: str(field(row, 'status')) }]
  })
}

function lineRow(line: string): Listed[] {
  if (!/^\s/.test(line)) return []
  const parts = line.trim().split(/\s+·\s+/)
  if (parts.length < 3) return []
  const status = parts.pop() ?? ''
  const kind = kindOf(parts.pop() ?? '')
  const named = /^(.*?)(?:\s+\[([^\]\s]+)\])?$/.exec(parts.join(' · '))
  const name = clip(named?.[1] ?? '', 160)
  if (!kind || !name) return []
  return [{ id: named?.[2] || name, name, kind, status }]
}

/**
 * The listed sessions with the times the store keeps: since when each is in
 * its state, and when one was last seen to go from running to idle. The
 * reading before counts only while it is fresh, with those it was missing; a
 * session it did not hold, or one listed after a long gap, starts with no times.
 */
export function carried(prev: RemoteReading, listed: readonly Listed[], done: number): RemoteSession[] {
  const isFresh = prev.readAt > 0 && done - prev.readAt <= REMOTE_STALE_MS
  const known: RemoteSession[] = isFresh ? [...(prev.missing ?? []), ...prev.sessions] : []
  const before = new Map(known.map(s => [s.id, s]))
  return listed.map((s): RemoteSession => {
    const p = before.get(s.id)
    if (!p) return { ...s, since: 0 }
    const was = remotePhase(p.status)
    const phase = remotePhase(s.status)
    const since = p.status === s.status ? p.since : done
    const finishedAt = was === 'busy' && phase === 'idle' ? done : p.finishedAt
    return { ...s, since, ...(finishedAt ? { finishedAt } : {}) }
  })
}

/** The sessions known before that a listing leaves out, less those left out for a day. */
function missingAfter(prev: RemoteReading, listed: readonly Listed[], done: number): MissingSession[] {
  const here = new Set(listed.map(s => s.id))
  return [...(prev.missing ?? []), ...prev.sessions.map(s => ({ ...s, missingSince: done }))].filter(
    s => !here.has(s.id) && done - s.missingSince < REMOTE_GONE_MS,
  )
}

/** Whether this process is listing them now. */
let inFlight = false
/** Until when this session leaves the listing to the others: its Remote Control off, or the tool refused. */
let quietUntil = 0

/**
 * Follows the listing in the shared store, for the pane, at each beat, and
 * lists them anew once it is due.
 */
export async function syncRemote($: Engine, now: number): Promise<void> {
  const held = await $.store.get(REMOTE_KEY, { isVersioned: true })
  const reading = remoteReadingOf(held.value)
  if (!inFlight && now >= (reading?.retryAt ?? 0) && now >= quietUntil) {
    void listRemote($, now, reading, held.version)
  }
  if (reading) await mirror($, reading)
}

/** Puts the listing where the pane reads it; unchanged, no redraw. */
async function mirror($: Engine, next: RemoteReading): Promise<void> {
  if (JSON.stringify(next) !== JSON.stringify(await readRemote($))) await writeRemote($, next)
}

/**
 * Lists them, once, if this session claims the listing: the claim moves the
 * next try out, so the others wait on this one and try themselves only if it
 * never finishes. A listing that worked is due again 30 seconds on, one that
 * failed 15; the sessions last listed stay until a newer listing.
 */
async function listRemote(
  $: Engine,
  now: number,
  prev: RemoteReading | undefined,
  version: number,
): Promise<void> {
  inFlight = true
  try {
    const base: RemoteReading = prev ?? { sessions: [], readAt: 0, retryAt: 0 }
    const claim: RemoteReading = { ...base, retryAt: now + REMOTE_CLAIM_MS }
    const { isSet } = await $.store.set(REMOTE_KEY, claim, { ifVersion: version })
    if (!isSet) return
    const [ran, host] = await Promise.all([
      $.tool.call({ tool: 'ListAgents' }).catch(() => undefined),
      hostOf($),
    ])
    const done = await $.clock.now()
    const next = readingAfter(base, ran, host, done)
    if (next.error === 'off') quietUntil = done + REMOTE_OFF_BACKOFF_MS
    if (next.error === 'denied') quietUntil = done + REMOTE_DENIED_BACKOFF_MS
    await $.store.set(REMOTE_KEY, next)
    await mirror($, next)
  } catch {
    // The claim stands; another session, or this one, tries again once it lapses.
  } finally {
    inFlight = false
  }
}

/** What a ListAgents call leaves in the store, from how it `ran` (undefined when it threw). */
function readingAfter(prev: RemoteReading, ran: unknown, host: string, done: number): RemoteReading {
  const failed = (error: NonNullable<RemoteReading['error']>): RemoteReading => ({
    ...prev,
    retryAt: done + REMOTE_RETRY_MS,
    error,
  })
  if (ran === undefined) return failed('failed')
  if (str(field(ran, 'deny'))) return failed('denied')
  if (field(ran, 'isError') === true) return failed('failed')
  const listed = remoteListingOf(field(ran, 'result'), host)
  if (!listed) return failed('failed')
  if (listed.isOff) return failed('off')
  const missing = missingAfter(prev, listed.sessions, done)
  return {
    sessions: carried(prev, listed.sessions, done),
    ...(missing.length > 0 ? { missing } : {}),
    readAt: done,
    retryAt: done + REMOTE_EVERY_MS,
  }
}

/** This computer's name, as a Remote Control session's default name says it; empty when unknown. */
async function hostOf($: Engine): Promise<string> {
  return ((await $.env.get('COMPUTERNAME')) || (await $.env.get('HOSTNAME')) || '').trim()
}

/**
 * The sessions the pane lists: none from a listing gone stale, and none that
 * goes by the name of a session the store already holds, as one of this
 * machine's own with Remote Control on does. Those waiting first, then those
 * running, then idle, then offline, each by name.
 */
export function shownRemote(
  reading: RemoteReading,
  now: number,
  localTitles: readonly string[],
): RemoteSession[] {
  if (reading.readAt === 0 || now - reading.readAt > REMOTE_STALE_MS) return []
  const local = new Set(localTitles.map(t => t.trim().toLowerCase()).filter(Boolean))
  const order: readonly RemotePhase[] = ['waiting', 'busy', 'idle', 'offline', 'other']
  return reading.sessions
    .filter(s => !local.has(s.name.trim().toLowerCase()))
    .sort(
      (a, b) =>
        order.indexOf(remotePhase(a.status)) - order.indexOf(remotePhase(b.status)) ||
        a.name.localeCompare(b.name),
    )
}

/**
 * Why the pane lists none, where it should say so: no fresh listing, and the
 * last try failed. `undefined` while it lists some, or nothing has failed.
 */
export function remoteNote(reading: RemoteReading, now: number): string | undefined {
  if (reading.readAt > 0 && now - reading.readAt <= REMOTE_STALE_MS) return undefined
  switch (reading.error) {
    case 'off':
      return '要有一個開著 Remote Control 的 session 才看得到'
    case 'denied':
      return 'Claude Code 不讓 mod 列出這些 session'
    case 'failed':
      return '讀不到雲端和其他電腦的 session'
    default:
      return undefined
  }
}

// ---------------------------------------------------------------- reading the store

/** A listing another session wrote, which may be another version's, or `undefined`. */
export function remoteReadingOf(value: unknown): RemoteReading | undefined {
  const sessions = field(value, 'sessions')
  if (!Array.isArray(sessions)) return undefined
  const error = str(field(value, 'error'))
  const left = field(value, 'missing')
  const missing = (Array.isArray(left) ? left : []).flatMap(m =>
    sessionOf(m).map(s => ({ ...s, missingSince: num(field(m, 'missingSince')) })),
  )
  return {
    sessions: sessions.flatMap(sessionOf),
    ...(missing.length > 0 ? { missing } : {}),
    readAt: num(field(value, 'readAt')),
    retryAt: num(field(value, 'retryAt')),
    ...(error === 'off' || error === 'denied' || error === 'failed' ? { error } : {}),
  }
}

function sessionOf(value: unknown): RemoteSession[] {
  const id = str(field(value, 'id'))
  const name = str(field(value, 'name'))
  const kind = field(value, 'kind')
  if (!id || !name || (kind !== 'cloud' && kind !== 'remote')) return []
  const finishedAt = num(field(value, 'finishedAt'))
  return [
    {
      id,
      name,
      kind,
      status: str(field(value, 'status')),
      since: num(field(value, 'since')),
      ...(finishedAt ? { finishedAt } : {}),
    },
  ]
}
