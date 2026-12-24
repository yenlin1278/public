import type { On } from 'claude-code'

import type {
  ColabReading,
  Quota,
  QuotaLine,
  QuotaWindow,
  RemoteReading,
  RemoteSession,
  SessionRecord,
  SkillSection,
  Snapshot,
} from '../types'
import { beat, editHidden, markRead } from './heartbeat'
import { isNotifyAllowed, setDiscordOn } from './notify'
import { isRemoteActive, remoteNote, remotePhase, shownRemote } from './remote'
import {
  ONLINE_MS,
  readCountdown,
  readDiscordOn,
  readHidden,
  readQuota,
  readRemote,
  readSkills,
  readSeen,
  readShowHidden,
  readSnapshot,
  writeShowHidden,
} from './state'
import { WAITING_FOR, ago, baseName, clockTime } from './util'

/** The pane's id and its tab's title. */
export const PANE = 'session-monitor'
export const TITLE = 'Sessions'

/**
 * `busy`: a turn runs, or only background work does.
 * `limited`: idle, its last turn stopped on the usage limit, until that lifts.
 * `unread`: idle, with a finished turn the person has not marked read.
 * `idle`: doing nothing at all.
 */
type Phase = 'busy' | 'waiting' | 'limited' | 'unread' | 'idle' | 'quiet'
type Row = SessionRecord & { phase: Phase }

/** How a row is drawn: its mark, its word, its color, and whether faint. */
type Look = { dot: string; word: string; color?: string; isFaint?: true }

/**
 * Each state's mark, its word, and the list's sections in the order the person
 * deals with them. Every state on the list has its color, idle green; a session
 * gone quiet is drawn faint.
 */
const PHASE: Record<Phase, Look> = {
  waiting: { dot: '●', word: '等你回應', color: 'warning' },
  limited: { dot: '●', word: '額度用完', color: 'error' },
  unread: { dot: '●', word: '未讀', color: 'suggestion' },
  busy: { dot: '●', word: '執行中', color: 'claude' },
  quiet: { dot: '◌', word: '沒有回應', color: 'inactive', isFaint: true },
  idle: { dot: '●', word: '閒置', color: 'success' },
}

/** A hidden session, whatever its state, is drawn faint and without color. */
function hiddenLook(phase: Phase): Look {
  return { dot: '○', word: PHASE[phase].word, isFaint: true }
}
const ORDER: readonly Phase[] = ['waiting', 'limited', 'unread', 'busy', 'quiet', 'idle']

/** A subagent's state; running, the usual one, goes unsaid. */
const AGENT_STATUS: Record<string, string> = {
  pending: '排隊中',
  running: '',
  waiting: '等待中',
  idle: '閒置',
}

/**
 * The countdown to the next refresh, by ticks left: a ring that thins a step a
 * second. All five come from one face (Segoe UI Symbol on Windows), so the
 * button keeps its size; the pie marks did not, as a desktop draws ● and ○ in
 * the CJK face, a full em wide, and the quarters in a narrower fallback face.
 */
const COUNTDOWN = ['🞅', '🞆', '🞇', '🞈', '🞉'] as const
/**
 * A terminal gives every mark one cell, so the pies keep their size there;
 * its fonts lack the rings, which come out wider than a cell.
 */
const TERMINAL_COUNTDOWN = ['○', '◔', '◑', '◕', '●'] as const

function countdownMark(left: number, isTerminal: boolean): string {
  const marks = isTerminal ? TERMINAL_COUNTDOWN : COUNTDOWN
  return marks[Math.min(marks.length, Math.max(1, Math.round(left))) - 1] ?? marks[4]
}

/**
 * Each quota source's dot and bar color: Claude's own orange, agy a vivid
 * blue, fully saturated and still brighter than the gray track. Purples read
 * faintly beside the track, the theme's pale lavender (`merged`) most of all.
 */
const QUOTA_COLOR: Record<QuotaLine['source'], string> = { claude: 'claude', agy: '#2979ff' }
/**
 * A bar's track on a desktop: darker than the theme's secondary gray
 * (`subtle`, #9c9c9c on the dark theme), which is about as light as the fills,
 * so a filled stretch stands out against it. A terminal keeps its own `subtle`.
 */
const QUOTA_TRACK = '#707070'
/**
 * The least columns for when a row's week starts over, `12/13 14:26`, at the
 * row's right end: about its width, so it sits close to the figures, and kept
 * by a row that has none, so the bars and figures stay lined up. A terminal
 * gives each of its 11 marks a cell; a desktop's digits are narrower, and the
 * column grows to the text should a face draw it wider.
 */
const QUOTA_RESET_WIDTH = { terminal: 11, desktop: 8 } as const
/**
 * What a reset is, in the text summary, where a bare time would say nothing;
 * the pane's column goes unnamed, after the week's share.
 */
const QUOTA_RESET_TITLE = '週重置'
/** As wide as a digit in tabular figures, so the shares line up. */
const FIGURE_SPACE = ' '

/** The share of a window used now, 0 to 100: one past its reset has started over. */
function usedOf(w: QuotaWindow | undefined, now: number): number | undefined {
  if (!w) return undefined
  if (w.resetsAt > 0 && now >= w.resetsAt) return 0
  return Math.min(100, Math.max(0, Math.round(w.used)))
}

/** A share as text, `7%`, a dash when unknown; padded, it lines up in a column. */
function shareText(used: number | undefined, isPadded: boolean): string {
  const text = used === undefined ? '—' : `${used}%`
  return isPadded ? text.padStart(4, FIGURE_SPACE) : text
}

/**
 * One quota row as drawn: its line, what it says, the five-hour share its bar
 * fills, and when its week starts over (`12/13 14:26`), where that is still ahead.
 */
type QuotaRow = { line: QuotaLine; text: string; used?: number; reset?: string }

/**
 * The Agent part's rows, Claude first, a row standing in for a source with
 * nothing to show yet; and when the quota was last brought up to date: when
 * agy and Colab, read together, were last read, as Claude's figures follow
 * every response (0 before any reading).
 */
function quotaRowsOf(
  q: Quota,
  now: number,
  isPadded: boolean,
): { rows: QuotaRow[]; updatedAt: number } {
  const rowOf = (line: QuotaLine): QuotaRow => {
    const fiveHour = usedOf(line.fiveHour, now)
    const week = usedOf(line.week, now)
    const weekResets = line.week?.resetsAt ?? 0
    return {
      line,
      used: fiveHour,
      text: `已使用 ${shareText(fiveHour, isPadded)} · 週 ${shareText(week, isPadded)}`,
      // Past it, the next is not known until the source is read again.
      ...(weekResets > now ? { reset: clockTime(weekResets) } : {}),
    }
  }
  const claude: QuotaRow[] = q.claude?.lines.length
    ? q.claude.lines.map(rowOf)
    : [{ line: { source: 'claude', name: 'Claude' }, text: '還沒有讀數' }]
  const agy: QuotaRow[] = q.agy?.lines.length
    ? q.agy.lines.map(rowOf)
    : [{ line: { source: 'agy', name: 'agy' }, text: q.agy?.error ? '讀不到額度' : '讀取中…' }]
  const toolsAt = Math.max(q.agy?.readAt ?? 0, q.colab?.readAt ?? 0)
  return { rows: [...claude, ...agy], updatedAt: toolsAt || q.claude?.readAt || 0 }
}

/** What the quota section says on its title's line: `上次更新: 12/09 13:30`, or nothing before a reading. */
function updatedText(updatedAt: number): string {
  return updatedAt > 0 ? `上次更新: ${clockTime(updatedAt)}` : ''
}

/**
 * The quota section's two parts, under its title, each named for what its
 * rows are: the agents whose use is capped (Claude, agy), and the compute the
 * account buys (Colab).
 */
const AGENT_TITLE = 'Agent'
const COMPUTE_TITLE = '算力'
/** The section of the person's listed skills. */
const SKILL_TITLE = 'Skill'

/** The Colab row's dot: Colab's amber, apart from Claude's orange and agy's blue. */
const COLAB_COLOR = '#f9ab00'
/** The Colab row's name. */
const COLAB_NAME = 'Colab'

/** The Colab row as drawn: what it says, and whether that is a failure. */
type ColabRow = { text: string; isError: boolean }

/**
 * The Colab row, or `undefined` where the quota section has no compute part:
 * colab not on this machine, or no answer from it yet. The figures are the
 * last that were read; a failure since says so in their place.
 */
function colabRowOf(c: ColabReading | undefined): ColabRow | undefined {
  if (!c || c.isMissing) return undefined
  if (c.error) return { text: c.error, isError: true }
  if (c.balance === undefined) return undefined
  // The balance alone, and the runtimes while any run: the rate per hour goes unsaid.
  const text = [`餘額 ${c.balance.toFixed(2)}`, c.active ? `執行中 ${c.active} 台` : '']
    .filter(Boolean)
    .join(' · ')
  return { text, isError: false }
}

/** The section of the cloud sessions and other computers' Remote Control sessions. */
const REMOTE_TITLE = '雲端與其他電腦'
/** Where such a session runs, on the line below its name. */
const REMOTE_KIND: Record<RemoteSession['kind'], string> = { cloud: '雲端', remote: 'Remote Control' }

/** How such a session is drawn: as a session here in that state, else its own word, gray. */
function remoteLook(s: RemoteSession): Look {
  const phase = remotePhase(s.status)
  if (phase === 'offline') return { dot: '●', word: '離線', color: 'inactive' }
  if (phase !== 'other') return PHASE[phase]
  return { dot: '●', word: s.status || '不明', color: 'inactive' }
}

/** The one fact worth reading about such a session, as far as the listings saw it. */
function remoteFactOf(s: RemoteSession, now: number): string {
  const phase = remotePhase(s.status)
  if (phase === 'busy' && s.since > 0) return `已跑 ${ago(now - s.since)}`
  if (phase === 'idle' && s.finishedAt) return `${clockTime(s.finishedAt)} 完成`
  return ''
}

/**
 * The sessions the remote section lists, those the person hid apart, and what
 * the section says when the listing holds none at all.
 */
function remoteOf(reading: RemoteReading, snap: Snapshot, hidden: ReadonlySet<string>) {
  const titles = snap.sessions.filter(s => !s.endedAt).map(s => s.title)
  const listed = shownRemote(reading, snap.now, titles)
  const sessions = listed.filter(s => !hidden.has(s.id))
  return {
    sessions,
    hidden: listed.filter(s => hidden.has(s.id)),
    note: listed.length > 0 ? undefined : remoteNote(reading, snap.now),
    waiting: sessions.filter(s => remotePhase(s.status) === 'waiting'),
  }
}

/** The seat the pane was last drawn in; unknown after a reload. */
let lastPlacement: string | undefined

/** Whether the pane was last drawn in a seat with room for its buttons (not a widget). */
export function isPaneFull(): boolean {
  return lastPlacement === 'dock' || lastPlacement === 'inline' || lastPlacement === 'full'
}

/** Whether the session's last turn stopped on the usage limit; the next turn clears it. */
function wasLimited(s: SessionRecord): boolean {
  return s.limitedAt > 0 && s.limitedAt >= s.turnStartedAt
}

/**
 * The live sessions `keep` picks, section by section, the most recently used
 * first within each. A session is unread when it finished a turn after the
 * person last sent it a prompt or marked it read, and no background work of
 * its own still runs; one the usage limit stopped is unread once the limit lifts.
 */
function rowsOf(
  snap: Snapshot,
  seen: Readonly<Record<string, number>>,
  keep: (id: string) => boolean,
): Row[] {
  return snap.sessions
    .filter(s => !s.endedAt && keep(s.id))
    .map((s): Row => {
      const seenAt = Math.max(seen[s.id] ?? 0, s.lastPromptAt)
      const isLimited = wasLimited(s) && (s.limitResetsAt === 0 || snap.now < s.limitResetsAt)
      // Idle means doing nothing at all: background work still running counts as running.
      const isWorking = s.tasks.length + s.agents.length > 0
      // A finished turn, a reply to the person or one a task's notice started,
      // is unread only once no background work runs: until then the work goes on.
      const isUnread = s.finishedAt > seenAt && !isWorking
      const phase: Phase =
        snap.now - s.lastSeen > ONLINE_MS
          ? 'quiet'
          : s.status === 'idle' && isLimited
            ? 'limited'
            : s.status === 'idle' && isUnread
              ? 'unread'
              : s.status === 'idle' && isWorking
                ? 'busy'
                : s.status
      return { ...s, phase }
    })
    .sort(
      (a, b) =>
        ORDER.indexOf(a.phase) - ORDER.indexOf(b.phase) ||
        Math.max(b.lastPromptAt, b.startedAt) - Math.max(a.lastPromptAt, a.startedAt),
    )
}

function countsOf(rows: readonly Row[]) {
  const n = (p: Phase) => rows.filter(r => r.phase === p).length
  return {
    waiting: n('waiting'),
    limited: n('limited'),
    /** When the last of the limits that stopped a session lifts; 0 when none says. */
    limitLiftsAt: Math.max(0, ...rows.filter(r => r.phase === 'limited').map(r => r.limitResetsAt)),
    unread: n('unread'),
    busy: n('busy'),
    quiet: n('quiet'),
    idle: n('idle'),
    background: rows
      .filter(r => r.phase !== 'quiet')
      .reduce((sum, r) => sum + r.tasks.length + r.agents.length, 0),
  }
}
type Counts = ReturnType<typeof countsOf>

/** The first line: what wants the person, `1 個等你回應、2 個未讀`. */
function leadOf(c: Counts): string {
  const parts = [
    c.waiting > 0 ? `${c.waiting} 個等你回應` : '',
    c.unread > 0 ? `${c.unread} 個未讀` : '',
  ].filter(Boolean)
  return parts.length > 0 ? parts.join('、') : '沒有 session 在等你'
}

/** The lead's color: amber while one waits, blue while one is unread. */
function leadColor(c: Counts): string | undefined {
  return c.waiting > 0 ? PHASE.waiting.color : c.unread > 0 ? PHASE.unread.color : undefined
}

/**
 * The first line and the one beneath it. While the usage limit stops a
 * session the limit leads, in red: every session on the account waits on it.
 */
function headlineOf(c: Counts): { text: string; color?: string; sub: string } {
  if (c.limited > 0) {
    const lifts = c.limitLiftsAt > 0 ? `，${clockTime(c.limitLiftsAt)} 恢復` : ''
    const sub = c.waiting + c.unread > 0 ? leadOf(c) : ''
    return { text: `額度用完${lifts}`, color: PHASE.limited.color, sub }
  }
  return { text: leadOf(c), color: leadColor(c), sub: '' }
}

/** The rest, `另外 1 個執行中、2 個閒置，背景程序 3 個`, for the glance and the text. */
function restOf(c: Counts): string {
  const parts = [
    c.busy > 0 ? `${c.busy} 個執行中` : '',
    c.quiet > 0 ? `${c.quiet} 個沒有回應` : '',
    c.idle > 0 ? `${c.idle} 個閒置` : '',
  ].filter(Boolean)
  const isAfterLead = c.waiting + c.unread > 0
  const sessions = parts.length > 0 ? `${isAfterLead ? '另外 ' : ''}${parts.join('、')}` : ''
  const background = c.background > 0 ? `背景程序 ${c.background} 個` : ''
  return [sessions, background].filter(Boolean).join('，')
}

/** The session's title; its folder is on the line below. */
function nameOf(r: SessionRecord): string {
  // An older version could take a lone tag the app put before the prompt.
  const title = /^<[^>]*>$/.test(r.title) ? '' : r.title
  return title || `未命名 (${r.id.slice(0, 8)})`
}

/** The one fact about the row's state worth reading, beside its folder. */
function factOf(r: Row, now: number): string {
  switch (r.phase) {
    case 'waiting':
      return WAITING_FOR[r.waitingFor ?? ''] ?? '等你回應'
    case 'busy':
      // Its turn has ended; only its background work runs.
      if (r.status === 'idle') return '背景執行中'
      return r.turnStartedAt > 0 ? `已跑 ${ago(now - r.turnStartedAt)}` : ''
    case 'limited':
      return r.limitResetsAt > 0 ? `${clockTime(r.limitResetsAt)} 恢復` : ''
    case 'unread':
    case 'idle':
      if (wasLimited(r)) return '額度已恢復'
      return r.finishedAt > 0 ? `${clockTime(r.finishedAt)} 完成` : ''
    case 'quiet':
      return `${ago(now - r.lastSeen)} 前最後回報`
  }
}

/** A row's background shells and subagents, each with what to say after it. */
function jobsOf(r: Row, now: number) {
  return [
    ...r.tasks.map(t => ({ id: t.id, kind: t.kind, label: t.label, note: ago(now - t.startedAt) })),
    ...r.agents.map(a => {
      const status = AGENT_STATUS[a.status] ?? a.status
      return {
        id: a.id,
        kind: a.type,
        label: a.label,
        note: `${status ? `${status} ` : ''}${ago(now - a.startedAt)}`,
      }
    }),
  ]
}

/** What the Skill section says in place of skills, where there are none to show. */
function skillsNote(skills: SkillSection): string {
  if (skills.state === 'failed') return '讀不到 skill 清單'
  return skills.state === 'read' && skills.names.length === 0 ? '清單裡的 skill 都還沒安裝' : ''
}

/** The Skill section as text; '' while the list is unread. */
function skillsText(skills: SkillSection): string {
  if (skills.state === 'unread') return ''
  return [SKILL_TITLE, skillsNote(skills), ...skills.names.map(n => `- ${n}`)].filter(Boolean).join('\n')
}

/** The pane's picture as plain text, for a surface that has no panes. */
export function summaryText(
  snap: Snapshot,
  hiddenIds: readonly string[],
  seen: Readonly<Record<string, number>>,
  quota: Quota = {},
  remote: RemoteReading = { sessions: [], readAt: 0, retryAt: 0 },
  skills: SkillSection = { state: 'unread', names: [] },
): string {
  const q = quotaRowsOf(quota, snap.now, false)
  const updated = updatedText(q.updatedAt)
  const colab = colabRowOf(quota.colab)
  const quotaLines = [
    `額度${updated ? `（${updated}）` : ''}`,
    AGENT_TITLE,
    ...q.rows.map(r => `- ${r.line.name}：${r.text}${r.reset ? ` · ${QUOTA_RESET_TITLE} ${r.reset}` : ''}`),
    ...(colab ? [COMPUTE_TITLE, `- ${COLAB_NAME}：${colab.text}`] : []),
  ]
  const far = remoteOf(remote, snap, new Set(hiddenIds))
  return [
    sessionsText(snap, hiddenIds, seen, far.waiting.length),
    remoteText(far, snap.now),
    quotaLines.join('\n'),
    skillsText(skills),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The remote section as text: each session with where it runs and its state, else why there are none. */
function remoteText(far: ReturnType<typeof remoteOf>, now: number): string {
  if (far.sessions.length === 0) return far.note ? `${REMOTE_TITLE}\n${far.note}` : ''
  return [
    REMOTE_TITLE,
    ...far.sessions.map(s => {
      const fact = remoteFactOf(s, now)
      return `- ${s.name}（${REMOTE_KIND[s.kind]}）：${remoteLook(s).word}${fact ? ` · ${fact}` : ''}`
    }),
  ].join('\n')
}

function sessionsText(
  snap: Snapshot,
  hiddenIds: readonly string[],
  seen: Readonly<Record<string, number>>,
  remoteWaiting: number,
): string {
  const isHidden = new Set(hiddenIds)
  const rows = rowsOf(snap, seen, id => !isHidden.has(id))
  if (rows.length === 0) return emptyText(hiddenIds.length)
  // A session elsewhere that waits on the person counts in the lead as one here does.
  const counted = countsOf(rows)
  const c = { ...counted, waiting: counted.waiting + remoteWaiting }
  const rest = restOf(c)
  const head = headlineOf(c)
  const lines = [`${[head.text, head.sub, rest].filter(Boolean).join('。')}。`]
  for (const phase of ORDER) {
    const members = rows.filter(r => r.phase === phase)
    if (members.length === 0) continue
    lines.push('', PHASE[phase].word)
    for (const r of members) {
      const fact = factOf(r, snap.now)
      lines.push(`- ${nameOf(r)} (${baseName(r.cwd)})${fact ? `：${fact}` : ''}`)
      for (const job of jobsOf(r, snap.now)) lines.push(`    ${job.kind}: ${job.label} (${job.note})`)
    }
  }
  return lines.join('\n')
}

function emptyText(hiddenCount: number): string {
  return `沒有要顯示的 session${hiddenCount > 0 ? `，已隱藏 ${hiddenCount} 個` : ''}。`
}

/** Draws the pane: a glance as the desktop app's widget, the full list anywhere else. */
export function drawPane(on: On): void {
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    lastPlacement = e.props.placement
    const snap = await readSnapshot($)
    const hiddenIds = await readHidden($)
    const seen = await readSeen($)
    const isHidden = new Set(hiddenIds)
    const rows = rowsOf(snap, seen, id => !isHidden.has(id))
    const hiddenRows = rowsOf(snap, seen, id => isHidden.has(id))
    const far = remoteOf(await readRemote($), snap, isHidden)
    const hiddenCount = hiddenRows.length + far.hidden.length
    // A session elsewhere that waits on the person counts in the lead as one here does.
    const counted = countsOf(rows)
    const c = { ...counted, waiting: counted.waiting + far.waiting.length }
    const head = headlineOf(c)

    // The glance: what wants the person, then the first of them by name: one
    // waiting here, else one waiting elsewhere, else one unread here.
    if (e.props.placement === 'widget') {
      const farWaiting = far.waiting[0]
      const urgent =
        rows.find(r => r.phase === 'waiting') ??
        (farWaiting ? undefined : rows.find(r => r.phase === 'unread'))
      const second =
        head.sub ||
        (urgent
          ? `${PHASE[urgent.phase].word}：${nameOf(urgent)}`
          : farWaiting
            ? `${PHASE.waiting.word}：${farWaiting.name}`
            : restOf(c))
      return (
        <Box flexDirection="column">
          <Text weight="semibold" color={head.color}>
            {head.text}
          </Text>
          {second ? (
            <Text dimColor wrap="truncate-end">
              {second}
            </Text>
          ) : null}
          <Text dimColor>輸入 /session-monitor 展開</Text>
        </Box>
      )
    }

    /** One session: its name and buttons, then its folder and its state's one fact. */
    const rowOf = (r: Row, isHiddenPage: boolean) => {
      const look = isHiddenPage ? hiddenLook(r.phase) : PHASE[r.phase]
      const fact = factOf(r, snap.now)
      // What it waits on, or when the limit lifts, keeps its state's color.
      const isLoud = !isHiddenPage && (r.phase === 'waiting' || r.phase === 'limited')
      const jobs = jobsOf(r, snap.now)
      return (
        <Box key={`row:${r.id}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
            {/* minWidth 0 lets a long name shrink and truncate instead of pushing the buttons off. */}
            <Box flexShrink={1} minWidth={0} overflow="hidden">
              <Text wrap="truncate-end">
                <Text color={look.color} dimColor={!look.color}>
                  {look.dot}{' '}
                </Text>
                <Text weight={look.isFaint ? 'regular' : 'semibold'} dimColor={look.isFaint}>
                  {nameOf(r)}
                </Text>
              </Text>
            </Box>
            <Box flexDirection="row" flexShrink={0} columnGap={1}>
              {isHiddenPage ? (
                <Button
                  key={`unhide:${r.id}`}
                  label="放回清單"
                  onPress={() => editHidden($, list => list.filter(id => id !== r.id))}
                />
              ) : null}
              {!isHiddenPage && r.phase === 'unread' ? (
                <Button
                  key={`read:${r.id}`}
                  label="已讀"
                  onPress={() => markRead($, r.id, r.finishedAt)}
                />
              ) : null}
              {/* Only a session doing nothing at all can be hidden: one that waits, is
                  unread or runs still wants the person, and one gone quiet is forgotten
                  on its own. */}
              {isHiddenPage || r.phase !== 'idle' ? null : (
                <Button
                  key={`hide:${r.id}`}
                  label="隱藏"
                  dimColor
                  onPress={() =>
                    editHidden($, list => (list.includes(r.id) ? list : [...list, r.id]))
                  }
                />
              )}
            </Box>
          </Box>
          <Box flexDirection="row" justifyContent="space-between" columnGap={2} paddingLeft={2}>
            <Box flexShrink={1} minWidth={0} overflow="hidden">
              <Text dimColor wrap="truncate-end">
                {baseName(r.cwd)}
              </Text>
            </Box>
            <Box flexDirection="row" flexShrink={0} columnGap={1}>
              {/* Out of its section, on the hidden page, a row says its state itself. */}
              {isHiddenPage ? (
                <Text color={look.color} dimColor={!look.color}>
                  {look.word}
                </Text>
              ) : null}
              {fact ? (
                <Text tabular color={isLoud ? look.color : undefined} dimColor={!isLoud}>
                  {fact}
                </Text>
              ) : null}
            </Box>
          </Box>
          {jobs.map((job, i) => (
            <Box
              key={`job:${r.id}:${job.id}`}
              flexDirection="row"
              justifyContent="space-between"
              columnGap={2}
              paddingLeft={2}
            >
              <Box flexShrink={1} minWidth={0} overflow="hidden">
                <Text wrap="truncate-end">
                  <Text dimColor>{i === jobs.length - 1 ? '└ ' : '├ '}</Text>
                  <Text dimColor>{job.kind}</Text> {job.label}
                </Text>
              </Box>
              <Box flexShrink={0}>
                <Text dimColor tabular>
                  {job.note}
                </Text>
              </Box>
            </Box>
          ))}
        </Box>
      )
    }

    /**
     * One session elsewhere: its name, then where it runs, and at the right
     * its state and that state's one fact. It can be hidden unless it runs or
     * waits for the person, so an offline one can, and is put back from the
     * hidden page; it has nothing to mark read, as no listing says what it
     * answered.
     */
    const remoteRowOf = (s: RemoteSession, isHiddenPage: boolean) => {
      const base = remoteLook(s)
      const look: Look = isHiddenPage ? { dot: '○', word: base.word, isFaint: true } : base
      const fact = remoteFactOf(s, snap.now)
      const canHide = !isRemoteActive(s.status)
      return (
        <Box key={`remote:${s.id}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
            {/* minWidth 0 lets a long name shrink and truncate instead of pushing the buttons off. */}
            <Box flexShrink={1} minWidth={0} overflow="hidden">
              <Text wrap="truncate-end">
                <Text color={look.color} dimColor={!look.color}>
                  {look.dot}{' '}
                </Text>
                <Text weight={look.isFaint ? 'regular' : 'semibold'} dimColor={look.isFaint}>
                  {s.name}
                </Text>
              </Text>
            </Box>
            <Box flexDirection="row" flexShrink={0} columnGap={1}>
              {isHiddenPage ? (
                <Button
                  key={`unhide:${s.id}`}
                  label="放回清單"
                  onPress={() => editHidden($, list => list.filter(id => id !== s.id))}
                />
              ) : null}
              {!isHiddenPage && canHide ? (
                <Button
                  key={`hide:${s.id}`}
                  label="隱藏"
                  dimColor
                  onPress={() =>
                    editHidden($, list => (list.includes(s.id) ? list : [...list, s.id]))
                  }
                />
              ) : null}
            </Box>
          </Box>
          <Box flexDirection="row" justifyContent="space-between" columnGap={2} paddingLeft={2}>
            <Box flexShrink={1} minWidth={0} overflow="hidden">
              <Text dimColor wrap="truncate-end">
                {REMOTE_KIND[s.kind]}
              </Text>
            </Box>
            <Box flexDirection="row" flexShrink={0} columnGap={1}>
              <Text color={look.color} dimColor={!look.color}>
                {look.word}
              </Text>
              {fact ? (
                <Text tabular dimColor>
                  {fact}
                </Text>
              ) : null}
            </Box>
          </Box>
        </Box>
      )
    }

    const width = Math.max(20, e.props.bodyColumns)

    // The hidden sessions have a page of their own. Looking at it changes
    // nothing: only a row's own button there puts a session back on the list.
    if (await readShowHidden($)) {
      return (
        <Box flexDirection="column" width={width} rowGap="md">
          <Box flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between" columnGap={2}>
              <Box flexShrink={1} minWidth={0} overflow="hidden">
                <Text size="heading" weight="semibold" wrap="truncate-end">
                  已隱藏 ({hiddenCount})
                </Text>
              </Box>
              <Box flexShrink={0}>
                <Button key="back" label="返回" onPress={() => writeShowHidden($, false)} />
              </Box>
            </Box>
            <Text dimColor>開始跑新一輪的 session 會自動回到清單。</Text>
          </Box>
          {hiddenCount === 0 ? (
            <Text dimColor>沒有隱藏的 session。</Text>
          ) : (
            <Box flexDirection="column" rowGap="sm">
              {hiddenRows.map(r => rowOf(r, true))}
              {far.hidden.map(s => remoteRowOf(s, true))}
            </Box>
          )}
        </Box>
      )
    }

    // Read here, past the widget, so only the full pane redraws each second.
    const left = await readCountdown($)
    const isDiscordOn = await readDiscordOn($)
    const held = await readQuota($)
    const skills = await readSkills($)
    const quota = quotaRowsOf(held, snap.now, true)
    const updated = updatedText(quota.updatedAt)
    const colab = colabRowOf(held.colab)
    // A desktop measures height in lines, so a third of one is a thin bar; a terminal's least is a cell.
    const barHeight = e.surface === 'terminal' ? 1 : 0.35
    const trackColor = e.surface === 'terminal' ? 'subtle' : QUOTA_TRACK
    const resetWidth = QUOTA_RESET_WIDTH[e.surface === 'terminal' ? 'terminal' : 'desktop']
    // The reset column, where any row has a reset ahead; none, and the bars have its room.
    const hasResets = quota.rows.some(r => r.reset)

    /**
     * One quota row, on two lines at any width: its name with the shares used
     * at the right; beneath, under the name, a bar the five-hour window fills
     * (the one that stops work first), and when the week starts over at the
     * right. The bar has the line to itself but for the reset, so it reads
     * long, and the figures are never cut.
     */
    const quotaRowOf = ({ line, text, used, reset }: QuotaRow) => {
      const color = QUOTA_COLOR[line.source]
      const bar = (
        <Box
          key={`track:${line.source}:${line.name}`}
          flexGrow={1}
          flexShrink={1}
          minWidth={4}
          height={barHeight}
          backgroundColor={trackColor}
          overflow="hidden"
          marginLeft={2}
        >
          {used ? (
            <Box
              key={`bar:${line.source}:${line.name}`}
              width={`${used}%`}
              height="100%"
              backgroundColor={color}
            />
          ) : null}
        </Box>
      )
      const name = (
        <Text wrap="truncate-end">
          <Text color={color}>●</Text> {line.name}
        </Text>
      )
      const figures = (
        <Text tabular dimColor>
          {text}
        </Text>
      )
      const resetAt = hasResets ? (
        <Box
          key={`reset:${line.source}:${line.name}`}
          minWidth={resetWidth}
          flexShrink={0}
          justifyContent="flex-end"
        >
          {reset ? (
            <Text tabular dimColor>
              {reset}
            </Text>
          ) : null}
        </Box>
      ) : null
      return (
        <Box key={`quota:${line.source}:${line.name}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
            <Box flexShrink={1} minWidth={0} overflow="hidden">
              {name}
            </Box>
            <Box flexShrink={0}>{figures}</Box>
          </Box>
          <Box flexDirection="row" alignItems="center" columnGap={2}>
            {bar}
            {resetAt}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" width={width} rowGap="md">
        <Box flexDirection="column" rowGap="sm">
          <Box flexDirection="column">
            <Text size="heading" weight="semibold" color={head.color}>
              {snap.now === 0 ? '讀取中…' : head.text}
            </Text>
            {head.sub ? <Text dimColor>{head.sub}</Text> : null}
          </Box>
          {/* The buttons always on their own line below the headline, so
              neither covers the other and nothing jumps as the countdown turns. */}
          <Box flexDirection="row" columnGap={1}>
            <Button
              key="refresh"
              label={`${countdownMark(left, e.surface === 'terminal')} 重新整理`}
              dimColor
              onPress={() => beat($)}
            />
            {/* Always there, so the row never shifts: 0 when nothing is hidden. */}
            <Button
              key="hidden-list"
              label={`已隱藏 (${hiddenCount})`}
              dimColor
              onPress={() => writeShowHidden($, true)}
            />
            {/* One switch for every session; with the mod's option off there is none.
                A green dot on, a red one off; the label still names it in words. */}
            {isNotifyAllowed() ? (
              <Button
                key="discord"
                label={isDiscordOn ? 'Discord 通知：開' : 'Discord 通知：關'}
                dimColor
                onPress={() => setDiscordOn($, !isDiscordOn)}
              >
                <Text color={isDiscordOn ? 'success' : 'error'}>
                  ●
                </Text>{' '}
                Discord 通知
              </Button>
            ) : null}
          </Box>
        </Box>
        {snap.now > 0 && rows.length === 0 && far.sessions.length === 0 ? (
          <Text dimColor>{emptyText(hiddenCount)}</Text>
        ) : null}
        {ORDER.map(phase => {
          const members = rows.filter(r => r.phase === phase)
          if (members.length === 0) return null
          return (
            <Box key={`group:${phase}`} flexDirection="column" rowGap="sm">
              <Text dimColor weight="semibold">
                {PHASE[phase].word} {members.length}
              </Text>
              {members.map(r => rowOf(r, false))}
            </Box>
          )
        })}
        {/* The cloud and other computers' sessions, below this machine's: one
            section, each row saying its state itself, as listed by a session
            with Remote Control on. With none listed, why, where that is known. */}
        {far.sessions.length > 0 || far.note ? (
          <Box key="group:remote" flexDirection="column" rowGap="sm">
            <Text dimColor weight="semibold">
              {far.sessions.length > 0 ? `${REMOTE_TITLE} ${far.sessions.length}` : REMOTE_TITLE}
            </Text>
            {far.note ? <Text dimColor>{far.note}</Text> : null}
            {far.sessions.map(s => remoteRowOf(s, false))}
          </Box>
        ) : null}
        {/* Always here, below every session, whatever the list holds. */}
        <Box flexDirection="column" rowGap="sm">
          {/* The title on the left, when it was last brought up to date on the
              right: once for both parts, as agy and Colab are read together. */}
          <Box key="quota:head" flexDirection="row" justifyContent="space-between" columnGap={1}>
            <Text dimColor weight="semibold">
              額度
            </Text>
            {updated ? (
              <Text dimColor>
                {updated}
              </Text>
            ) : null}
          </Box>
          <Box key="quota:agent" flexDirection="column" rowGap="sm">
            <Text dimColor>
              {AGENT_TITLE}
            </Text>
            {quota.rows.map(quotaRowOf)}
          </Box>
          {/* Where colab answers on this machine. Compute units have no share
              used, so the row has figures and no bar: one line at any width,
              as an agent row's first, the name cut short before the figures. */}
          {colab ? (
            <Box key="quota:compute" flexDirection="column" rowGap="sm">
              <Text dimColor>
                {COMPUTE_TITLE}
              </Text>
              <Box
                key="colab:row"
                flexDirection="row"
                justifyContent="space-between"
                columnGap={2}
              >
                <Box flexShrink={1} minWidth={0} overflow="hidden">
                  <Text wrap="truncate-end">
                    <Text color={COLAB_COLOR}>●</Text> {COLAB_NAME}
                  </Text>
                </Box>
                <Box flexShrink={0}>
                  {colab.isError ? (
                    <Text color="warning">{colab.text}</Text>
                  ) : (
                    <Text tabular dimColor>
                      {colab.text}
                    </Text>
                  )}
                </Box>
              </Box>
            </Box>
          ) : null}
        </Box>
        {/* Below the compute units: the person's listed skills installed here.
            Not there until the list is read. */}
        {skills.state === 'unread' ? null : (
          <Box key="skills" flexDirection="column" rowGap="sm">
            <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
              <Text dimColor weight="semibold">
                {SKILL_TITLE}
              </Text>
              {skills.names.length > 0 ? <Text dimColor>已裝 {skills.names.length}</Text> : null}
            </Box>
            {skillsNote(skills) ? <Text dimColor>{skillsNote(skills)}</Text> : null}
            {skills.names.map(name => (
              <Box key={`skill:${name}`}>
                <Text wrap="truncate-end">
                  <Text color="success">●</Text> {name}
                </Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
