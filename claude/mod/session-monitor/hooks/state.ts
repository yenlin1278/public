import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { BgTask, LocalInfo, Snapshot } from '../types'

type Engine = EngineInterface

/** Keys in the store every session on this machine shares. */
export const RECORD_PREFIX = 'session:'
/** By session id, when the person hid it. */
export const HIDDEN_KEY = 'pref:hidden-at'
/** An older version's hidden list: ids alone. */
export const LEGACY_HIDDEN_KEY = 'pref:hidden'
export const SEEN_KEY = 'pref:seen'
/** Whether Discord is told, as any session's pane last set it: false once turned off. */
export const DISCORD_KEY = 'pref:discord'

/** How often each session writes its record. */
export const BEAT_MS = 5_000
/** How often the pane's countdown to the next beat moves on. */
export const TICK_MS = 1_000
/** The ticks from one beat to the next. */
export const TICKS_PER_BEAT = BEAT_MS / TICK_MS
/** A record older than this (six beats) is shown as not answering. */
export const ONLINE_MS = 30_000
/** A record older than this is removed. An ended one goes at the next beat. */
export const FORGET_MS = 2 * 60_000
/** The most background tasks one record lists. */
export const MAX_TASKS = 30

// The session's own values, which survive a hot reload of the mod. This file
// alone reads and writes them; the others go through the functions below.
// Change a shape tag when its value's shape changes: an older value is then
// read as the initial instead of being misread.

/** This session's background tasks that still run. */
const tasks = atom({ plugin: 'session-monitor', key: 'tasks' } as const, [], { shape: 'tasks-2' })

/** This session's name, start, last prompt and state. */
const local = atom(
  { plugin: 'session-monitor', key: 'local' } as const,
  { title: '', startedAt: 0, lastPromptAt: 0, status: 'idle' },
  { shape: 'local-1' },
)

/** Every session's record, as the last heartbeat read them: what the pane draws. */
const snapshot = atom(
  { plugin: 'session-monitor', key: 'snapshot' } as const,
  { now: 0, sessions: [] },
  { shape: 'snapshot-6' },
)

/** The sessions the person hid, mirrored from the shared store. */
const hidden = atom({ plugin: 'session-monitor', key: 'hidden' } as const, [])

/** What the person marked read, mirrored from the shared store. */
const seen = atom({ plugin: 'session-monitor', key: 'seen' } as const, {})

/** Whether this session's pane is on its page of hidden sessions. */
const showHidden = atom({ plugin: 'session-monitor', key: 'showHidden' } as const, false)

/** The ticks left before this session's next beat: what the pane's countdown draws. */
const countdown = atom({ plugin: 'session-monitor', key: 'countdown' } as const, TICKS_PER_BEAT)

/** Whether Discord is told, mirrored from the shared store: what the pane's button shows. */
const discordOn = atom({ plugin: 'session-monitor', key: 'discordOn' } as const, true)

// A read made while the pane draws subscribes the drawing: a later write draws it again.

export async function readTasks($: Engine): Promise<BgTask[]> {
  return [...(await read($, tasks))]
}

export async function editTasks($: Engine, fn: (list: BgTask[]) => BgTask[]): Promise<void> {
  await update($, tasks, list => fn([...list]))
}

export async function readLocal($: Engine): Promise<LocalInfo> {
  return read($, local)
}

export async function editLocal($: Engine, fn: (info: LocalInfo) => LocalInfo): Promise<void> {
  await update($, local, fn)
}

export async function readSnapshot($: Engine): Promise<Snapshot> {
  return read($, snapshot)
}

export async function writeSnapshot($: Engine, value: Snapshot): Promise<void> {
  await update($, snapshot, () => value)
}

export async function readHidden($: Engine): Promise<string[]> {
  return [...(await read($, hidden))]
}

export async function writeHidden($: Engine, ids: string[]): Promise<void> {
  await update($, hidden, () => ids)
}

export async function readSeen($: Engine): Promise<Record<string, number>> {
  return { ...(await read($, seen)) }
}

export async function writeSeen($: Engine, marks: Record<string, number>): Promise<void> {
  await update($, seen, () => marks)
}

export async function readShowHidden($: Engine): Promise<boolean> {
  return read($, showHidden)
}

export async function writeShowHidden($: Engine, value: boolean): Promise<void> {
  await update($, showHidden, () => value)
}

export async function readCountdown($: Engine): Promise<number> {
  return read($, countdown)
}

export async function writeCountdown($: Engine, ticks: number): Promise<void> {
  await update($, countdown, () => ticks)
}

export async function readDiscordOn($: Engine): Promise<boolean> {
  return read($, discordOn)
}

export async function writeDiscordOn($: Engine, on: boolean): Promise<void> {
  await update($, discordOn, () => on)
}
