import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'

const NOW = 1_800_000_000_000

const PANE = {
  plugin: 'session-monitor',
  component: 'Pane',
  requestId: 'session-monitor',
  props: {
    title: 'Sessions',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

/** Another session's record, as that session would have written it. */
const other = {
  id: 'S-other',
  cwd: 'C:\\work\\other',
  title: 'fix the parser',
  startedAt: NOW - 600_000,
  lastSeen: NOW - 2_000,
  lastPromptAt: NOW - 1_000,
  status: 'waiting',
  waitingFor: 'permission prompt',
  tasks: [
    { id: 'b9', kind: 'shell', label: 'npm run dev', startedAt: NOW - 60_000 },
    // How an older version of the mod kept a finished task: never shown.
    { id: 'b8', kind: 'shell', label: 'old build', status: 'completed', startedAt: NOW - 90_000 },
  ],
  agents: [],
}

/** A session that just ended: the next refresh drops it. */
const old = { ...other, id: 'S-old', title: 'old one', lastSeen: NOW - 5_000, endedAt: NOW - 5_000 }
/** A session silent for a minute: still listed, as not answering. */
const quiet = { ...other, id: 'S-quiet', title: 'gone quiet', lastSeen: NOW - 60_000, lastPromptAt: 0, tasks: [] }
/** A session that finished a turn a minute after the person's last prompt there. */
const done = {
  id: 'S-done',
  cwd: 'C:/work/report',
  title: 'write the report',
  startedAt: NOW - 600_000,
  lastSeen: NOW - 2_000,
  lastPromptAt: NOW - 120_000,
  finishedAt: NOW - 60_000,
  status: 'idle',
  tasks: [],
  agents: [],
}
/** A session opened and left alone: doing nothing at all. */
const resting = { ...done, id: 'S-rest', cwd: 'C:/work/rest', title: 'resting one', lastPromptAt: 0, finishedAt: 0 }
/** A session silent for ten minutes: forgotten. */
const lost = { ...quiet, id: 'S-lost', title: 'long lost', lastSeen: NOW - 600_000 }

// Nothing sits beneath the plugin: these hooks stand for the engine.
function engine(
  on: On,
  {
    isPlaced = true,
    transcript,
    records = {},
    rateLimits = [],
    webhook,
  }: {
    isPlaced?: boolean
    transcript?: string
    records?: Record<string, unknown>
    rateLimits?: SessionRateLimit[]
    /** What the webhook file holds; no file when left out. */
    webhook?: string
  } = {},
) {
  const opens: unknown[] = []
  const closes: unknown[] = []
  /** What was posted to Discord. */
  const posts: { url: string; content: string; allowed_mentions: unknown }[] = []
  mock.store(on, {
    'session:S-other': other,
    'session:S-old': old,
    'session:S-quiet': quiet,
    'session:S-lost': lost,
    ...records,
  })
  const clock = mock.clock(on, { now: NOW })
  on('session.id', () => ({ value: 'S-self' }))
  on('session.cwd', () => ({ value: 'C:/work/mod' }))
  const transcriptPath = transcript === undefined ? '' : 'C:/t/S-self.jsonl'
  // The session's state as the engine last reported it.
  let state: { status: 'busy' | 'waiting' | 'idle'; waitingFor?: string } = { status: 'busy' }
  on('session.info', () => ({ value: { transcriptPath, state } }))
  on('fs.stat', () => ({
    value: { kind: 'file' as const, size: (transcript ?? '').length, mtimeMs: NOW, isLink: false },
  }))
  on('fs.read', (_, e) => {
    // The engine writes the path with the platform's own slashes.
    if (e.path.replace(/\\/g, '/') === 'C:/Users/me/.claude/discord_webhook.url') {
      return webhook === undefined ? { deny: 'no such file' } : { value: webhook }
    }
    const from = e.offset ?? 0
    return { value: (transcript ?? '').slice(from, from + (e.length ?? Infinity)) }
  })
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:/Users/me' : undefined }))
  on('http.fetch', (_, e) => {
    const body = JSON.parse(String(e.init?.body ?? '{}'))
    posts.push({ url: e.url, content: body.content, allowed_mentions: body.allowed_mentions })
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('session.state', (_, e) => {
    state = { status: e.status, ...(e.waitingFor ? { waitingFor: e.waitingFor } : {}) }
    return { status: e.status }
  })
  on('agent.list', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'session-monitor' } }))
  on('ui.open', (_, e) => {
    opens.push(e)
    return { value: isPlaced ? { isPlaced: true } : { isPlaced: false, reason: 'no surface' } }
  })
  on('ui.close', (_, e) => {
    closes.push(e.id)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.run', () => ({ text: '' }))
  on('tool.call', () => ({
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' },
  }))
  on('classic.Stop', () => ({}))
  on('classic.StopFailure', () => ({}))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits } }))
  return { opens, closes, clock, posts }
}

/** The person typing the mod's slash command at the prompt. */
const RUN = {
  command: 'session-monitor',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

async function startWithShell($: Engine) {
  await $.session.start({ cwd: 'C:/work/mod', surface: 'desktop', isInteractive: true })
  await $.tool.call({
    tool: 'Bash',
    command: 'sleep 100',
    description: 'long sleep',
    run_in_background: true,
  })
  return $.command.run(RUN)
}

test('the pane shows every session and their background shells', async ($, on) => {
  engine(on)
  const ran = await startWithShell($)
  // The command only opens the pane: its line is never sent to the model.
  expect(ran.text).toBe('已開啟 Sessions 面板。')
  expect(ran.isTextDisplayOnly).toBe(true)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await ui.find({ type: 'Text', text: /long sleep/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /npm run dev/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /old build/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /fix the parser/ })).toBeTruthy()
    // A Windows folder shows by its last part alone.
    expect(await ui.find({ type: 'Text', text: 'other' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /C:/ })).toBeFalsy()
    // No tags beside the names.
    expect(await ui.find({ type: 'Text', text: /最近使用|本 session/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /old one/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /long lost/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /gone quiet/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /沒有回應/ })).toBeTruthy()
    // The lead says what wants the person; the sections say each state once.
    expect(await ui.find({ type: 'Text', text: '1 個等你回應' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '等你回應 1' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '等你核准權限' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /沒有背景程序/ })).toBeFalsy()
    // Nothing offers to show what has ended.
    expect(await ui.find({ type: 'Button', text: /已結束/ })).toBeFalsy()
    await ui.unmount()
  }
})

test('the turn-end list settles a shell that finished unseen', async ($, on) => {
  engine(on)
  await startWithShell($)
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [] })
  await $.command.run(RUN)

  // A finished shell leaves the list; only what still runs is shown.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /long sleep/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /npm run dev/ })).toBeTruthy()
  await ui.unmount()
})

test('the refresh button counts down to the next refresh, a ring that thins a step a second', async ($, on) => {
  const { clock } = engine(on)
  await startWithShell($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const mark = async () => (await ui.find({ key: 'refresh' }))?.text
  // The shell's time is reckoned at the last refresh: 0s at the start, 5s after the next.
  const shellTime = async (text: string) => Boolean(await ui.find({ type: 'Text', text }))

  expect(await mark()).toBe('🞉 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('🞈 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('🞇 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('🞆 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('🞅 重新整理')
  expect(await shellTime('0s')).toBe(true)

  // The fifth second refreshes, and the count starts again.
  await clock.advance(1_000)
  expect(await mark()).toBe('🞉 重新整理')
  expect(await shellTime('5s')).toBe(true)

  // A refresh asked for between starts it again too.
  await clock.advance(2_000)
  expect(await mark()).toBe('🞇 重新整理')
  await ui.press({ key: 'refresh' })
  expect(await mark()).toBe('🞉 重新整理')
  await ui.unmount()
})

test('a terminal counts down with the pie marks, one cell each', async ($, on) => {
  const { clock } = engine(on)
  await startWithShell($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const mark = async () => (await ui.find({ key: 'refresh' }))?.text

  expect(await mark()).toBe('● 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('◕ 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('◑ 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('◔ 重新整理')
  await clock.advance(1_000)
  expect(await mark()).toBe('○ 重新整理')
  await ui.unmount()
})

test('the widget reads at a glance', async ($, on) => {
  engine(on)
  await startWithShell($)

  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, placement: 'widget' },
    surface: 'desktop',
  })
  expect(await ui.find({ type: 'Text', text: '1 個等你回應' })).toBeTruthy()
  // The first session that wants the person, by name.
  expect(await ui.find({ type: 'Text', text: '等你回應：fix the parser' })).toBeTruthy()
  await ui.unmount()
})

test('with no pane, the command shows the summary to the person alone', async ($, on) => {
  engine(on, { isPlaced: false })
  const ran = await startWithShell($)

  expect(ran.text).toContain('long sleep')
  expect(ran.text).toContain('fix the parser')
  expect(ran.text).toContain('\n等你回應\n')
  expect(ran.text).toContain('等你核准權限')
  expect(ran.isTextDisplayOnly).toBe(true)
})

test('only an idle session has a hide button, and the hidden ones a page of their own', async ($, on) => {
  engine(on, { records: { 'session:S-rest': resting, 'session:S-done': done } })
  await startWithShell($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  // One that waits, is unread, runs or has gone quiet still wants the person, or goes on its own.
  expect(await ui.find({ key: 'hide:S-rest' })).toBeTruthy()
  expect(await ui.find({ key: 'hide:S-other' })).toBeFalsy()
  expect(await ui.find({ key: 'hide:S-done' })).toBeFalsy()
  expect(await ui.find({ key: 'hide:S-self' })).toBeFalsy()
  expect(await ui.find({ key: 'hide:S-quiet' })).toBeFalsy()
  // Read, the unread one is idle, and can be hidden.
  await ui.press({ key: 'read:S-done' })
  expect(await ui.find({ key: 'hide:S-done' })).toBeTruthy()

  // The button is always there, so the row never shifts: 0 when nothing is hidden.
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (0)')
  await ui.press({ key: 'hide:S-rest' })

  // That session alone is gone; the rest stay.
  expect(await ui.find({ type: 'Text', text: /resting one/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /fix the parser/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /gone quiet/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /long sleep/ })).toBeTruthy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')

  // The choice is in the shared store: a refresh keeps it.
  await $.command.run(RUN)
  expect(await ui.find({ type: 'Text', text: /resting one/ })).toBeFalsy()

  // The page lists the hidden sessions, and looking at it puts none back.
  await ui.press({ key: 'hidden-list' })
  expect(await ui.find({ type: 'Text', text: '已隱藏 (1)' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /自動回到清單/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /resting one/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /fix the parser/ })).toBeFalsy()
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /resting one/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /fix the parser/ })).toBeTruthy()

  // A row's own button there brings that session back.
  await ui.press({ key: 'hidden-list' })
  await ui.press({ key: 'unhide:S-rest' })
  expect(await ui.find({ type: 'Text', text: /沒有隱藏的 session/ })).toBeTruthy()
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /resting one/ })).toBeTruthy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (0)')
  await ui.unmount()
})

test('a hidden session that starts a turn again comes back to the list', async ($, on) => {
  const { clock } = engine(on)
  await startWithShell($)
  // Its turn over and its shell reported finished: it does nothing at all, so it can be hidden.
  await $.session.state({ status: 'idle' })
  await $.prompt.submit({
    text: '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>',
    origin: { kind: 'task-notification' },
    wait: false,
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'hide:S-self' })
  expect(await ui.find({ type: 'Text', text: '未命名 (S-self)' })).toBeFalsy()

  // A refresh does not bring it back.
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: '未命名 (S-self)' })).toBeFalsy()

  // It starts a turn after it was hidden: it woke up.
  await clock.advance(1_000)
  await $.session.state({ status: 'busy' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: '未命名 (S-self)' })).toBeTruthy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (0)')
  await ui.unmount()
})

test('a list an older version hid is kept', async ($, on) => {
  engine(on, { records: { 'pref:hidden': ['S-other'] } })
  await startWithShell($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /fix the parser/ })).toBeFalsy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')
  await ui.unmount()
})

test('the command turns the small widget into the full pane, buttons and all', async ($, on) => {
  const { opens, closes } = engine(on)
  await $.session.start({ cwd: 'C:/work/mod', surface: 'desktop', isInteractive: true })

  // The pane as the desktop app first seats it: a widget, with no buttons.
  const widget = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, placement: 'widget' },
    surface: 'desktop',
  })
  expect(await widget.find({ key: 'refresh' })).toBeFalsy()
  await widget.unmount()

  await $.command.run(RUN)
  expect(closes).toContain('session-monitor')
  expect(opens.at(-1)).toEqual({ id: 'session-monitor', title: 'Sessions', focus: true })

  // Drawn docked, it has the button.
  const docked = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await docked.find({ key: 'refresh' })).toBeTruthy()
  await docked.unmount()
})

test('each session goes by its title, its folder on the line below', async ($, on) => {
  const transcript = [
    JSON.stringify({ type: 'user', message: { content: 'hi' } }),
    JSON.stringify({ type: 'custom-title', customTitle: 'old name', sessionId: 'S-self' }),
    JSON.stringify({ type: 'custom-title', customTitle: '修好 parser', sessionId: 'S-self' }),
    JSON.stringify({ type: 'custom-title', customTitle: 'not this one', sessionId: 'S-elsewhere' }),
    '',
  ].join('\n')
  engine(on, { transcript })
  await startWithShell($)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '修好 parser' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /old name|not this one/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: 'mod' })).toBeTruthy()
  await ui.unmount()
})

test('with no title yet, a session goes by its first line, past the tags before it', async ($, on) => {
  engine(on)
  await startWithShell($)

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '未命名 (S-self)' })).toBeTruthy()
  await ui.unmount()

  await $.prompt.submit({
    text: '<system-reminder>\nnotes for the model\n</system-reminder>\nmake the parser faster\nand smaller',
    origin: { kind: 'composer' },
    wait: false,
  })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'make the parser faster' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /system-reminder|未命名/ })).toBeFalsy()
  await ui.unmount()
})

test('a session that finished is unread until it is marked read', async ($, on) => {
  engine(on, { records: { 'session:S-done': done } })
  await startWithShell($)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '1 個等你回應、1 個未讀' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  // When it finished, as local month, day and time.
  const at = new Date(NOW - 60_000)
  const two = (n: number) => String(n).padStart(2, '0')
  const stamp = `${two(at.getMonth() + 1)}/${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
  expect(await ui.find({ type: 'Text', text: 'report' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: `${stamp} 跑完` })).toBeTruthy()
  expect(await ui.find({ type: 'Button', text: '已讀' })).toBeTruthy()
  // Unread is its own state: the row does not say idle as well.
  expect(await ui.find({ type: 'Text', text: /閒置/ })).toBeFalsy()

  await ui.press({ key: 'read:S-done' })
  expect(await ui.find({ type: 'Text', text: /未讀/ })).toBeFalsy()
  expect(await ui.find({ type: 'Button', text: '已讀' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /閒置/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '1 個等你回應' })).toBeTruthy()
  // Read, it still says when it finished.
  expect(await ui.find({ type: 'Text', text: `${stamp} 跑完` })).toBeTruthy()
  await ui.unmount()
})

test('this session is unread once its turn ends, and read again after a prompt', async ($, on) => {
  engine(on)
  await startWithShell($)
  await $.session.state({ status: 'busy' })

  // While its turn runs, the row says for how long.
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '已跑 0s' })).toBeTruthy()
  await ui.unmount()

  await $.session.state({ status: 'idle' })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '1 個等你回應、1 個未讀' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', text: '已讀' })).toBeTruthy()
  await ui.unmount()

  // Sending it a prompt means the person has read it.
  await $.prompt.submit({ text: 'thanks', origin: { kind: 'composer' }, wait: false })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /未讀/ })).toBeFalsy()
  await ui.unmount()
})

/** A moment as the pane writes it: local month, day and time. */
function stampOf(ms: number): string {
  const at = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(at.getMonth() + 1)}/${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** When the used-up window lifts: a minute from now. */
const LIFTS = NOW + 60_000

/** A turn of this session that dies on an API error. */
async function failTurn($: Engine) {
  await $.session.state({ status: 'busy' })
  await $.turn.complete({ answer: '', durationMs: 1_000, isAborted: false, turnId: 't1', reason: 'error' })
  await $.session.state({ status: 'idle' })
}

test('a turn the usage limit stopped shows a red light until the limit lifts', async ($, on) => {
  const { clock } = engine(on, {
    rateLimits: [{ kind: 'five_hour', percentUsed: 100, resetsAt: new Date(LIFTS).toISOString() }],
  })
  await startWithShell($)
  await failTurn($)

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The limit leads, with when it lifts; who else waits is said beneath it.
  expect(await ui.find({ type: 'Text', text: `額度用完，${stampOf(LIFTS)} 恢復` })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '1 個等你回應' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '額度用完 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: `${stampOf(LIFTS)} 恢復` })).toBeTruthy()
  // The turn did not finish: nothing to mark read yet.
  expect(await ui.find({ key: 'read:S-self' })).toBeFalsy()
  await ui.unmount()

  // Once it lifts, the stopped work wants the person.
  await clock.advance(61_000)
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /額度用完/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '額度已恢復' })).toBeTruthy()
  await ui.unmount()
})

test('an API error with quota left is an ordinary finish; a rate-limit failure is a limit', async ($, on) => {
  const { clock } = engine(on, { rateLimits: [{ kind: 'five_hour', percentUsed: 40 }] })
  await startWithShell($)
  await failTurn($)

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /額度/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  await ui.unmount()

  // The engine says the turn failed on a rate limit: stopped, with no time to give.
  await $.classic.StopFailure({ error: 'rate_limit' })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '額度用完' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '額度用完 1' })).toBeTruthy()
  await ui.unmount()

  // The next turn clears it.
  await clock.advance(1_000)
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'idle' })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /額度/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  await ui.unmount()
})

test('a session whose turn ended but whose background work runs is running, not idle', async ($, on) => {
  engine(on)
  await startWithShell($)
  await $.session.state({ status: 'idle' })

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '執行中 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '背景執行中' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /閒置/ })).toBeFalsy()
  await ui.unmount()

  // Its shell reports back finished: now it does nothing at all.
  await $.prompt.submit({
    text: '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>',
    origin: { kind: 'task-notification' },
    wait: false,
  })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '閒置 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /背景執行中/ })).toBeFalsy()
  await ui.unmount()
})

test('the watch the app keeps on a published artifact is not background work', async ($, on) => {
  const WATCH = 'live updates for artifact https://claude.ai/artifact/abc (re-armed on session resume)'
  // An older version listed the watch in the record it wrote.
  const deck = {
    ...resting,
    id: 'S-deck',
    title: 'make the deck',
    tasks: [{ id: 'w0', kind: 'monitor', label: WATCH, startedAt: NOW - 60_000 }],
  }
  engine(on, { records: { 'session:S-deck': deck } })
  await startWithShell($)
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [
      { id: 'w1', type: 'monitor', status: 'running', description: WATCH },
      { id: 'm1', type: 'monitor', status: 'running', description: 'phase watch' },
    ],
  })
  await $.session.state({ status: 'idle' })

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The watch is not shown; a real monitor beside it still is.
  expect(await ui.find({ type: 'Text', text: /live updates/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /phase watch/ })).toBeTruthy()
  // The older record's session does nothing at all: idle, and can be hidden.
  expect(await ui.find({ key: 'hide:S-deck' })).toBeTruthy()
  await ui.unmount()

  // The real monitor ends; the watch alone does not keep this session running.
  await $.prompt.submit({
    text: '<task-notification><task-id>m1</task-id><status>completed</status></task-notification>',
    origin: { kind: 'task-notification' },
    wait: false,
  })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /背景執行中/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '閒置 2' })).toBeTruthy()
  await ui.unmount()
})

/** A monitor's event: one phase of a longer run ended, and the monitor runs on. */
const PHASE_DONE = '<task-id>m1</task-id><summary>Monitor event: "phase 1 done"</summary><event>phase 1 done</event>'
/** The monitor's last notice: it has ended. */
const RUN_DONE = '<task-id>m1</task-id><status>completed</status><summary>Monitor "phase watch" ended</summary>'

/** The person's turn: it starts a monitor over a run of many phases and ends. */
async function startRun($: Engine, clock: { advance: (ms: number) => Promise<unknown> }) {
  await clock.advance(1_000)
  await $.prompt.submit({ text: 'run the ten phases', origin: { kind: 'composer' }, wait: false })
  await $.session.state({ status: 'busy' })
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [{ id: 'm1', type: 'monitor', status: 'running', description: 'phase watch' }],
  })
  await clock.advance(1_000)
  await $.session.state({ status: 'idle' })
}

/** A turn a background task's notice starts, and its end. */
async function noticeTurn($: Engine, clock: { advance: (ms: number) => Promise<unknown> }, body: string) {
  await clock.advance(1_000)
  await $.prompt.submit({
    text: `<task-notification>${body}</task-notification>`,
    origin: { kind: 'task-notification' },
    wait: false,
  })
  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  await $.session.state({ status: 'idle' })
}

test('a phase of a longer run that Claude answers is not unread until the run ends', async ($, on) => {
  const { clock } = engine(on)
  await startWithShell($)

  // The person's turn answered them: unread at once, though the run goes on.
  await startRun($, clock)
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  await ui.press({ key: 'read:S-self' })
  await ui.unmount()

  // A phase ends; Claude's turn about it ends while the run goes on: not done yet.
  await noticeTurn($, clock, PHASE_DONE)
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /未讀/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '執行中 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '背景執行中' })).toBeTruthy()
  // The monitor's event did not take it off the list.
  expect(await ui.find({ type: 'Text', text: /phase watch/ })).toBeTruthy()
  await ui.unmount()

  // The run ends, and so does the turn about it: now it wants the person.
  await noticeTurn($, clock, RUN_DONE)
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /phase watch/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /背景執行中/ })).toBeFalsy()
  await ui.unmount()
})

test('a reply the person has not read stays unread through the turns about phases', async ($, on) => {
  const { clock } = engine(on)
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, PHASE_DONE)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  await ui.unmount()
})

/** A Discord webhook, as the person's file holds it. */
const HOOK_URL = 'https://discord.com/api/webhooks/1/test'

/** A beat, and the messages it sent on their way: they go out unawaited. */
async function told($: Engine) {
  await $.command.run(RUN)
  await new Promise(resolve => setTimeout(resolve, 20))
}

test('Discord hears once of a finished reply, a wait and a limit, through the webhook on file', async ($, on) => {
  const { clock, posts } = engine(on, { webhook: `${HOOK_URL}\n` })
  await startWithShell($)
  // What happened before the session was watched is not told.
  expect(posts).toHaveLength(0)

  // The person's turn ends while a shell still runs: a reply whose work runs on.
  await clock.advance(1_000)
  await $.prompt.submit({ text: 'build the report', origin: { kind: 'composer' }, wait: false })
  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  await $.session.state({ status: 'idle' })
  await told($)
  expect(posts.map(p => p.content)).toEqual(['⏳ Claude 回覆完成，背景還在跑：build the report（1 個背景程序）'])
  expect(posts[0]?.url).toBe(HOOK_URL)
  // A title never pings anyone.
  expect(posts[0]?.allowed_mentions).toEqual({ parse: [] })

  // Beats that follow tell it no more.
  await told($)
  expect(posts).toHaveLength(1)

  // A permission prompt: told as it starts, with what it waits on.
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await told($)
  expect(posts[1]?.content).toBe('⏸️ Claude 正在等你回應：build the report（等你核准權限）')

  // The turn goes on and stops on the usage limit: the limit, and no finish.
  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  await $.classic.StopFailure({ error: 'rate_limit' })
  await $.session.state({ status: 'idle' })
  await told($)
  expect(posts.slice(2).map(p => p.content)).toEqual(['⛔ Claude 用量額度用完：build the report'])
})

test('Discord hears of a run of phases only once the run ends', async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  await startRun($, clock)
  await told($)
  expect(posts).toHaveLength(1)

  // A phase ends and Claude answers it while the run goes on: nothing told.
  await noticeTurn($, clock, PHASE_DONE)
  await told($)
  expect(posts).toHaveLength(1)

  // The run ends, and so does the turn about it.
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  // The reply that started the run said its work runs on; the run's end is done.
  expect(posts.map(p => p.content)).toEqual([
    '⏳ Claude 回覆完成，背景還在跑：run the ten phases（1 個背景程序）',
    '✅ Claude 任務完成：run the ten phases',
  ])
})

test('with the option off, Discord hears nothing', { options: { discordNotify: false } }, async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  await startRun($, clock)
  await told($)
  expect(posts).toHaveLength(0)
  // The option rules: the pane offers no switch.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'discord' })).toBeFalsy()
  await ui.unmount()
})

test("the pane's Discord switch turns telling off and on", async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const label = async () => (await ui.find({ key: 'discord' }))?.text
  expect(await label()).toBe('Discord 通知：開')

  // Off: a finished reply is not told.
  await ui.press({ key: 'discord' })
  expect(await label()).toBe('Discord 通知：關')
  await startRun($, clock)
  await told($)
  expect(posts).toHaveLength(0)

  // On again: what ended while it was off is not told late; the next finish is.
  await ui.press({ key: 'discord' })
  expect(await label()).toBe('Discord 通知：開')
  await told($)
  expect(posts).toHaveLength(0)
  await clock.advance(1_000)
  await $.prompt.submit({ text: 'one more', origin: { kind: 'composer' }, wait: false })
  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  await $.session.state({ status: 'idle' })
  await told($)
  expect(posts.map(p => p.content)).toEqual(['⏳ Claude 回覆完成，背景還在跑：run the ten phases（1 個背景程序）'])
  await ui.unmount()
})

test('a Discord switch another session turned off holds here too', async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL, records: { 'pref:discord': false } })
  await startWithShell($)
  await startRun($, clock)
  await told($)
  expect(posts).toHaveLength(0)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'discord' }))?.text).toBe('Discord 通知：關')
  await ui.unmount()
})

test('with no webhook on file, nothing is sent', async ($, on) => {
  const { clock, posts } = engine(on)
  await startWithShell($)
  await startRun($, clock)
  await told($)
  expect(posts).toHaveLength(0)
})

test('a file that names some other address is never sent to', async ($, on) => {
  const { clock, posts } = engine(on, { webhook: 'https://example.com/api/webhooks/1/test' })
  await startWithShell($)
  await startRun($, clock)
  await told($)
  expect(posts).toHaveLength(0)
})
