import type { EngineInterface } from 'claude-code'

import type { BgAgent, BgTask, SessionRecord } from '../types'
import {
  FORGET_MS,
  HIDDEN_KEY,
  LEGACY_HIDDEN_KEY,
  MAX_TASKS,
  RECORD_PREFIX,
  REMOTE_KEY,
  SEEN_KEY,
  TICKS_PER_BEAT,
  readCountdown,
  readDiscordOn,
  readHidden,
  readLocal,
  readSeen,
  readTasks,
  writeCountdown,
  writeDiscordOn,
  writeHidden,
  writeSeen,
  writeSnapshot,
} from './state'
import { isDiscordOn, noticesOf, sendNotice } from './notify'
import { syncQuota } from './quota'
import { isRemoteActive, remoteReadingOf, syncRemote } from './remote'
import { syncSkills } from './skills'
import { sessionTitle } from './title'
import { clip, field, isArtifactWatch, num, str } from './util'

// Each session writes one record about itself to `$.store`, which every
// session on this machine shares, and reads all the records back. That is how
// one session's pane shows the others.

type Engine = EngineInterface

/** Agent states that mean it has not finished. */
const LIVE_AGENT = new Set(['pending', 'running', 'waiting', 'idle'])

let inFlight: Promise<void> | undefined
let beatAgain = false
/** What this session last wrote, for the record it leaves as it ends. */
let lastRecord: SessionRecord | undefined
/** Ids this process ended (a /clear goes on under a new one): never written live again. */
const endedIds = new Set<string>()
/** Runs this session's changes to the person's marks one at a time. */
let marksQueue: Promise<unknown> = Promise.resolve()

/**
 * Writes this session's record, then reads every session's back. Beats asked
 * for while one runs fold into one more, and the promise settles after it.
 */
export function beat($: Engine): Promise<void> {
  if (inFlight) {
    beatAgain = true
    return inFlight
  }
  inFlight = (async () => {
    try {
      do {
        beatAgain = false
        await beatOnce($)
      } while (beatAgain)
    } catch {
      // A missed beat is made up by the next one.
    } finally {
      inFlight = undefined
    }
  })()
  return inFlight
}

/**
 * One tick of the countdown to the next beat, which the pane draws: the last
 * tick beats. Every beat, whatever asked for it, starts the count again.
 */
export async function tick($: Engine): Promise<void> {
  const left = await readCountdown($)
  if (left > 1) {
    await writeCountdown($, left - 1)
    return
  }
  await writeCountdown($, TICKS_PER_BEAT)
  void beat($)
}

/** One beat through this very call, folded into none under way, for an answer that waits on it. */
export async function beatNow($: Engine): Promise<void> {
  try {
    await beatOnce($)
  } catch {
    // What the last beat read stands.
  }
}

async function beatOnce($: Engine): Promise<void> {
  const now = await $.clock.now()
  const [id, cwd, info, agents, mine, taskList] = await Promise.all([
    $.session.id(),
    $.session.cwd(),
    $.session.info(),
    $.agent.list().catch(() => []),
    readLocal($),
    readTasks($),
  ])
  const state = info.state ?? { status: mine.status, waitingFor: mine.waitingFor }
  // The app's name for the session, else the first line the person wrote.
  const named = await sessionTitle($, id, info.transcriptPath)

  const record: SessionRecord = {
    id,
    cwd,
    title: named || mine.title,
    startedAt: mine.startedAt || now,
    lastSeen: now,
    lastPromptAt: mine.lastPromptAt,
    finishedAt: mine.finishedAt ?? 0,
    // A finish an older version kept counts as a reply, as it did then.
    repliedAt: mine.repliedAt ?? mine.finishedAt ?? 0,
    turnStartedAt: mine.turnStartedAt ?? 0,
    limitedAt: mine.limitedAt ?? 0,
    limitResetsAt: mine.limitResetsAt ?? 0,
    status: state.status,
    ...(state.waitingFor ? { waitingFor: state.waitingFor } : {}),
    tasks: taskList.slice(-MAX_TASKS),
    agents: agents
      .filter(a => LIVE_AGENT.has(a.status))
      .map(a => ({
        id: a.id,
        type: a.type,
        label: clip((a.label || a.description).split('\n')[0] ?? '', 160),
        status: a.status,
        startedAt: a.startTime,
      })),
  }
  // A beat under way as the session ends must not bring its record back.
  if (endedIds.has(id)) return
  lastRecord = record
  for (const notice of noticesOf(record)) void sendNotice($, notice)
  await $.store.set(RECORD_PREFIX + id, record)

  const sessions = await collect($, now)
  await writeSnapshot($, { now, sessions })
  await writeCountdown($, TICKS_PER_BEAT)
  await syncMarks($, sessions)
  // Follows the Discord switch another session's pane turned; unchanged, no redraw.
  const isOn = await isDiscordOn($)
  if (isOn !== (await readDiscordOn($))) await writeDiscordOn($, isOn)
  // The quota section's figures; a miss leaves what the last beat read.
  await syncQuota($, now).catch(() => undefined)
  // The cloud and other computers' sessions; a miss leaves what the last listing found.
  await syncRemote($, now).catch(() => undefined)
  // The Skill section, which no state waits on: the next beat need not wait for
  // it either. A miss leaves what it last showed.
  void syncSkills($, now).catch(() => undefined)
}

/** Every live record in the store. Ended and long-silent ones are removed on the way. */
async function collect($: Engine, now: number): Promise<SessionRecord[]> {
  const keys = (await $.store.keys()).filter(k => k.startsWith(RECORD_PREFIX))
  const reads = await Promise.all(
    keys.map(async key => ({ key, held: await $.store.get(key, { isVersioned: true }) })),
  )
  const out: SessionRecord[] = []
  for (const { key, held } of reads) {
    const rec = asRecord(held.value)
    if (!rec || rec.endedAt || now - rec.lastSeen > FORGET_MS) {
      // Only while nobody wrote it since it was read.
      await $.store.delete(key, { ifVersion: held.version }).catch(() => undefined)
      continue
    }
    out.push(rec)
  }
  return out
}

/** Leaves a last record, marked ended, so the next heartbeat anywhere drops it. */
export async function markEnded($: Engine, sessionId: string): Promise<void> {
  endedIds.add(sessionId)
  const now = await $.clock.now()
  const base: SessionRecord =
    lastRecord?.id === sessionId
      ? lastRecord
      : {
          id: sessionId,
          cwd: '',
          title: '',
          startedAt: now,
          lastSeen: now,
          lastPromptAt: 0,
          finishedAt: 0,
          repliedAt: 0,
          turnStartedAt: 0,
          limitedAt: 0,
          limitResetsAt: 0,
          status: 'idle',
          tasks: [],
          agents: [],
        }
  await $.store.set(RECORD_PREFIX + sessionId, {
    ...base,
    status: 'idle',
    lastSeen: now,
    endedAt: now,
  })
}

// ---------------------------------------------------------------- the person's marks
//
// What the person hid and what they marked read live in the shared store, so a
// press in any session's pane counts in all of them. Both are kept by session
// id with a time: when it was hidden, and the finish marked read.

type Marks = Record<string, number>

function idsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function marksOf(value: unknown): Marks {
  const out: Marks = {}
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [id, at] of Object.entries(value)) {
      if (typeof at === 'number' && isFinite(at)) out[id] = at
    }
  }
  return out
}

function sameMarks(a: Marks, b: Marks): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => a[k] === b[k])
}

function without(marks: Marks, drop: (id: string) => boolean): Marks {
  return Object.fromEntries(Object.entries(marks).filter(([id]) => !drop(id)))
}

/** Runs `job` after this session's earlier changes to the marks have settled. */
function queued(job: () => Promise<void>): Promise<void> {
  const run = marksQueue.then(job, job)
  marksQueue = run.catch(() => undefined)
  return run
}

/** The hidden sessions; an older version's list is taken over once, as hidden now. */
async function sharedHidden($: Engine): Promise<Marks> {
  const value = await $.store.get(HIDDEN_KEY)
  if (value !== undefined) return marksOf(value)
  const legacy = idsOf(await $.store.get(LEGACY_HIDDEN_KEY))
  if (legacy.length === 0) return {}
  const now = await $.clock.now()
  const marks: Marks = Object.fromEntries(legacy.map(id => [id, now]))
  // Only while no session has written the new list yet.
  await $.store.set(HIDDEN_KEY, marks, { ifVersion: 0 })
  return marksOf(await $.store.get(HIDDEN_KEY))
}

/**
 * Follows what another session's pane marked. Forgets sessions that are gone,
 * and puts back on the list a hidden session that started a turn since it was
 * hidden: one that woke up.
 *
 * A session elsewhere counts as there while the last listing of them holds
 * it, fresh or not, and for a day after one leaves it out, as a listing can
 * miss some for once. So a hidden one stays hidden meanwhile. It woke up once
 * a listing saw it start to run or wait since it was hidden, or finish; its
 * computer going offline or coming back is no work of its own, and leaves it
 * hidden.
 */
function syncMarks($: Engine, sessions: readonly SessionRecord[]): Promise<void> {
  return queued(async () => {
    const byId = new Map(sessions.map(s => [s.id, s]))
    const elsewhere = remoteReadingOf(await $.store.get(REMOTE_KEY))
    const far = new Map(
      [...(elsewhere?.missing ?? []), ...(elsewhere?.sessions ?? [])].map(s => [s.id, s]),
    )
    const hidden = await sharedHidden($)
    const seen = marksOf(await $.store.get(SEEN_KEY))
    // A session may have started since `sessions` was read: forget an id
    // only while the store still holds no live record for it.
    const gone = new Set<string>()
    for (const id of new Set([...Object.keys(hidden), ...Object.keys(seen)])) {
      if (byId.has(id) || far.has(id)) continue
      const rec = asRecord(await $.store.get(RECORD_PREFIX + id))
      if (!rec || rec.endedAt) gone.add(id)
    }
    const woken = new Set(
      Object.entries(hidden)
        .filter(([id, at]) => {
          const rec = byId.get(id)
          if (rec) return Math.max(rec.turnStartedAt, rec.lastPromptAt) > at
          const there = far.get(id)
          if (!there) return false
          return (isRemoteActive(there.status) && there.since > at) || (there.finishedAt ?? 0) > at
        })
        .map(([id]) => id),
    )
    const drop = (id: string) => gone.has(id) || woken.has(id)

    if (Object.keys(hidden).some(drop)) {
      await casHidden($, marks => without(marks, drop))
    } else if (Object.keys(hidden).join(',') !== (await readHidden($)).join(',')) {
      await writeHidden($, Object.keys(hidden))
    }

    if (Object.keys(seen).some(id => gone.has(id))) {
      await casSeen($, marks => without(marks, id => gone.has(id)))
    } else if (!sameMarks(seen, await readSeen($))) {
      await writeSeen($, seen)
    }
  })
}

/**
 * Changes the hidden list in the shared store, compare-and-set so two panes
 * editing at once both land, then mirrors it into the state the pane draws.
 * A session newly hidden is dated now.
 */
export function editHidden($: Engine, fn: (list: string[]) => string[]): Promise<void> {
  return queued(async () => {
    const now = await $.clock.now()
    await casHidden($, marks =>
      Object.fromEntries(fn(Object.keys(marks)).map(id => [id, marks[id] ?? now])),
    )
  })
}

/** Marks a session read up to the finish the person saw. */
export function markRead($: Engine, sessionId: string, finishedAt: number): Promise<void> {
  return queued(() =>
    casSeen($, marks => ({ ...marks, [sessionId]: Math.max(marks[sessionId] ?? 0, finishedAt) })),
  )
}

function casHidden($: Engine, fn: (marks: Marks) => Marks): Promise<void> {
  return cas($, HIDDEN_KEY, marksOf, fn, next => writeHidden($, Object.keys(next)))
}

function casSeen($: Engine, fn: (marks: Marks) => Marks): Promise<void> {
  return cas($, SEEN_KEY, marksOf, fn, next => writeSeen($, next))
}

/** Compare-and-set on a shared key, again on a miss, then the mirror of what landed. */
async function cas<T>(
  $: Engine,
  key: string,
  parse: (value: unknown) => T,
  fn: (value: T) => T,
  mirror: (value: T) => Promise<void>,
): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const held = await $.store.get(key, { isVersioned: true })
    const next = fn(parse(held.value))
    const { isSet } = await $.store.set(key, next, { ifVersion: held.version })
    if (isSet) {
      await mirror(next)
      return
    }
  }
}

// ---------------------------------------------------------------- reading records

/** Reads a record another session wrote, which may be another version's, or `undefined`. */
function asRecord(value: unknown): SessionRecord | undefined {
  const id = str(field(value, 'id'))
  const lastSeen = num(field(value, 'lastSeen'))
  if (!id || !lastSeen) return undefined
  const status = str(field(value, 'status'))
  const waitingFor = str(field(value, 'waitingFor'))
  const endedAt = num(field(value, 'endedAt'))
  const finishedAt = num(field(value, 'finishedAt'))
  // An older version's record has no replies apart: every finish counts, as it did then.
  const replied = field(value, 'repliedAt')
  return {
    id,
    cwd: str(field(value, 'cwd')),
    title: str(field(value, 'title')),
    startedAt: num(field(value, 'startedAt')),
    lastSeen,
    lastPromptAt: num(field(value, 'lastPromptAt')),
    finishedAt,
    repliedAt: replied === undefined ? finishedAt : num(replied),
    turnStartedAt: num(field(value, 'turnStartedAt')),
    limitedAt: num(field(value, 'limitedAt')),
    limitResetsAt: num(field(value, 'limitResetsAt')),
    status: status === 'busy' || status === 'waiting' ? status : 'idle',
    ...(waitingFor ? { waitingFor } : {}),
    ...(endedAt ? { endedAt } : {}),
    tasks: tasksOf(field(value, 'tasks')),
    agents: agentsOf(field(value, 'agents')),
  }
}

function tasksOf(value: unknown): BgTask[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((t): BgTask[] => {
    const id = str(field(t, 'id'))
    const status = str(field(t, 'status'))
    const kind = str(field(t, 'kind')) || 'task'
    const label = str(field(t, 'label'))
    // An older version kept finished tasks a while, marked so, and listed an
    // artifact's comment watch as work.
    if (!id || (status && status !== 'running') || isArtifactWatch(kind, label)) return []
    return [{ id, kind, label, startedAt: num(field(t, 'startedAt')) }]
  })
}

function agentsOf(value: unknown): BgAgent[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((a): BgAgent[] => {
    const id = str(field(a, 'id'))
    if (!id) return []
    return [
      {
        id,
        type: str(field(a, 'type')) || 'agent',
        label: str(field(a, 'label')),
        status: str(field(a, 'status')),
        startedAt: num(field(a, 'startedAt')),
      },
    ]
  })
}
