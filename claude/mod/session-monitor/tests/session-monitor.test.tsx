import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'

const NOW = 1_800_000_000_000

/** For a test that advances the clock through many minutes, beat by beat: more time than the usual 5 s. */
const SIMULATES_LONG = { timeoutMs: 20_000 } as const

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

/** What ListAgents answers in a session where Remote Control is off. */
const REMOTE_OFF = {
  listing: [
    'This session is mod work [0f0f0f] — the name other sessions use to message it.',
    '',
    'No reachable agents — no other Claude session is running on this machine right now.',
    '',
    '[Cloud sessions and other computers are not listed because Remote Control is off in this session. The user can turn it on with the Remote Control switch in the app; then list again.]',
  ].join('\n'),
}

/** A ListAgents row of a session elsewhere. */
function peer(name: string, type: string, status: string, id = `session_${name.replace(/\W+/g, '_')}`) {
  return { name, ref: id.slice(-6), id, type, status }
}

/**
 * What ListAgents answers with Remote Control on: a cloud session and another
 * computer's, beside rows the pane leaves out: this computer's own Remote
 * Control session, one of this machine's sessions by its title, and a peer on
 * this machine.
 */
function remoteOn(cloudStatus = 'idle', otherStatus = 'busy') {
  return {
    listing: '(the same, as text)',
    sections: [
      {
        kind: 'peers',
        total: 5,
        rows: [
          peer('plan the paper', 'cloud', cloudStatus, 'session_cloud1'),
          peer('Chat on desktop-a1b2c3', 'Remote Control', otherStatus, 'session_rc1'),
          peer('Chat on my-pc', 'Remote Control', 'idle'),
          peer('fix the parser', 'Remote Control', 'idle'),
          peer('a peer here', 'local', 'idle'),
        ],
      },
    ],
  }
}

/** Where the windowless launcher is built, in the mod's data folder. */
const LAUNCHER = 'C:\\data\\quiet-1.exe'

// Nothing sits beneath the plugin: these hooks stand for the engine.
function engine(
  on: On,
  {
    isPlaced = true,
    transcript,
    records = {},
    rateLimits = [],
    webhook,
    agy,
    colab,
    windows,
    listing = REMOTE_OFF,
    skillList,
    installed = [],
  }: {
    isPlaced?: boolean
    transcript?: string
    records?: Record<string, unknown>
    rateLimits?: SessionRateLimit[]
    /** What the webhook file holds; no file when left out. */
    webhook?: string
    /** What `agy usage` prints; agy cannot start when left out. */
    agy?: string
    /** How `colab usage` ends (exit code 0 unless given); not installed when left out. */
    colab?: { stdout?: string; stderr?: string; exitCode?: number }
    /**
     * A Windows machine: its C# compiler there unless `csc` is false, the
     * launcher built already when `built`, agy on the PATH unless `agyOnPath` is false.
     */
    windows?: { csc?: boolean; built?: boolean; agyOnPath?: boolean }
    /** What the ListAgents tool answers the mod: Remote Control off unless given; `deny` refuses it. */
    listing?: unknown
    /** The person's list of skills on the web; not there when left out. */
    skillList?: string
    /** The skills the engine says this session has, each `source|name` or `source|name|plugin`. */
    installed?: string[]
  } = {},
) {
  let agentsListing = listing
  /** How many times the mod called ListAgents. */
  const listings: number[] = []
  let isBuilt = windows?.built === true
  /** The commands the mod ran, each by its argv. */
  const runs: (readonly string[])[] = []
  /** The environment each of those commands was given, in the same order. */
  const envs: (Readonly<Record<string, string>> | undefined)[] = []
  /** The `colab usage` runs, kept apart from `runs`: each argv and the input it was given. */
  const colabRuns: { argv: readonly string[]; stdin?: string }[] = []
  const opens: unknown[] = []
  const closes: unknown[] = []
  /** What was posted to Discord. */
  const posts: { url: string; content: string; username?: string; allowed_mentions: unknown }[] = []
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
  on('fs.stat', (_, e) => {
    if (windows && e.path === LAUNCHER && !isBuilt) return { deny: 'no such file' }
    if (windows && e.path.endsWith('csc.exe') && windows.csc === false) return { deny: 'no such file' }
    return { value: { kind: 'file' as const, size: (transcript ?? '').length, mtimeMs: NOW, isLink: false } }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: 'C:\\data' } }))
  on('fs.read', (_, e) => {
    // The engine writes the path with the platform's own slashes.
    if (e.path.replace(/\\/g, '/') === 'C:/Users/me/.claude/discord_webhook.url') {
      return webhook === undefined ? { deny: 'no such file' } : { value: webhook }
    }
    const from = e.offset ?? 0
    return { value: (transcript ?? '').slice(from, from + (e.length ?? Infinity)) }
  })
  const vars: Record<string, string> = {
    USERPROFILE: 'C:/Users/me',
    COMPUTERNAME: 'MY-PC',
    ...(windows ? { WINDIR: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' } : {}),
  }
  on('env.get', (_, e) => ({ value: vars[e.name] }))
  /** The addresses a list of skills was read from. */
  const listReads: string[] = []
  let skillsText = skillList
  /** Changes the list on the web; `undefined` takes it away. */
  const setSkillList = (next: string | undefined) => {
    skillsText = next
  }
  on('http.fetch', (_, e) => {
    if (e.url.endsWith('.md')) {
      listReads.push(e.url)
      const isThere = skillsText !== undefined
      return { value: { status: isThere ? 200 : 404, ok: isThere, headers: {}, text: skillsText ?? '' } }
    }
    const body = JSON.parse(String(e.init?.body ?? '{}'))
    posts.push({
      url: e.url,
      content: body.content,
      ...(body.username === undefined ? {} : { username: body.username }),
      allowed_mentions: body.allowed_mentions,
    })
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
  on('tool.call', (_, e) => {
    if (e.tool === 'ListAgents') {
      listings.push(listings.length)
      return agentsListing === 'deny' ? { deny: 'not allowed' } : ({ result: agentsListing } as never)
    }
    return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' } }
  })
  on('classic.Stop', () => ({}))
  on('classic.StopFailure', () => ({}))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.usage', (_, e) => {
    const skillFrontmatter = installed.map(s => {
      const [source, name, pluginName] = s.split('|')
      return { source, name, tokens: 10, ...(pluginName ? { pluginName } : {}) }
    })
    // The engine breaks the context down only when asked to.
    const context = { window: 200_000, ...(e.breakdown ? { breakdown: { skills: { skillFrontmatter } } } : {}) }
    return { value: { startedAt: NOW, context, rateLimits } } as never
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  const exited = (exitCode: number, stdout = '', stderr = '') => ({
    value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
  })
  on('process.run', (_, e) => {
    if (e.argv.some(a => a.includes('colab usage'))) {
      colabRuns.push({ argv: e.argv, ...(e.init?.stdin !== undefined ? { stdin: e.init.stdin } : {}) })
      // The shell, in WSL or not, answers 127 for a colab it cannot find.
      if (!colab) return exited(127, '', 'sh: 1: exec: colab: not found')
      return exited(colab.exitCode ?? 0, colab.stdout, colab.stderr)
    }
    runs.push(e.argv)
    envs.push(e.init?.env)
    const [program, ...rest] = e.argv
    if (program?.endsWith('csc.exe')) {
      isBuilt = true
      return exited(0)
    }
    // The launcher answers 127 for a program it cannot start.
    if (program === LAUNCHER) {
      const isFound = agy !== undefined && (rest[0] !== 'agy' || windows?.agyOnPath !== false)
      return isFound ? exited(0, agy) : exited(127)
    }
    if (agy === undefined) return { deny: 'not found' }
    return exited(0, agy)
  })
  /** Changes what ListAgents answers from the next call on. */
  const setListing = (next: unknown) => {
    agentsListing = next
  }
  return { opens, closes, clock, posts, runs, envs, colabRuns, listings, setListing, listReads, setSkillList }
}

/** What `agy usage` prints: what is left of each model group's two windows. */
const AGY_OUT = [
  'Gemini Models\tWeekly Limit Remaining\t33%\t2027-01-20T06:26:58Z',
  'Gemini Models\tFive Hour Limit Remaining\t100%\t2027-01-15T10:21:15Z',
  'Claude and GPT models\tWeekly Limit Remaining\t61%\t2027-01-21T16:23:18Z',
  'Claude and GPT models\tFive Hour Limit Remaining\t87%\t2027-01-15T10:12:29Z',
  '',
].join('\r\n')

/** The account's windows as the last response reported them (NOW is 2027-01-15 08:00 UTC). */
const CLAUDE_LIMITS: SessionRateLimit[] = [
  { kind: 'five_hour', percentUsed: 12, resetsAt: '2027-01-15T10:00:00Z' },
  { kind: 'seven_day', percentUsed: 40, resetsAt: '2027-01-20T00:00:00Z' },
]

/** The person typing the mod's slash command at the prompt. */
const RUN = {
  command: 'session-monitor',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

/** This session, opened with no background work, and its pane. */
async function startQuiet($: Engine) {
  await $.session.start({ cwd: 'C:/work/mod', surface: 'desktop', isInteractive: true })
  return $.command.run(RUN)
}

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
  expect(await ui.find({ type: 'Text', text: `${stamp} 完成` })).toBeTruthy()
  expect(await ui.find({ type: 'Button', text: '已讀' })).toBeTruthy()
  // Unread is its own state: the row does not say idle as well.
  expect(await ui.find({ type: 'Text', text: /閒置/ })).toBeFalsy()

  await ui.press({ key: 'read:S-done' })
  expect(await ui.find({ type: 'Text', text: /未讀/ })).toBeFalsy()
  expect(await ui.find({ type: 'Button', text: '已讀' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /閒置/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '1 個等你回應' })).toBeTruthy()
  // Read, it still says when it finished.
  expect(await ui.find({ type: 'Text', text: `${stamp} 完成` })).toBeTruthy()
  await ui.unmount()
})

test('this session is unread once its turn ends, and read again after a prompt', async ($, on) => {
  engine(on)
  await startQuiet($)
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
  await startQuiet($)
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
  await startQuiet($)
  await failTurn($)

  // The quota section is always there; no word of a limit is.
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /額度用完|額度已恢復/ })).toBeFalsy()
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
  expect(await ui.find({ type: 'Text', text: /額度用完|額度已恢復/ })).toBeFalsy()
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

test('a session is not unread while its background work runs, even after replying to the person', async ($, on) => {
  const { clock } = engine(on)
  await startWithShell($)

  // The person's turn answered them, but the run it started goes on: still running.
  await startRun($, clock)
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /未讀/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '執行中 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '背景執行中' })).toBeTruthy()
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

test('a reply the person has not read is unread as soon as its background work ends', async ($, on) => {
  const { clock } = engine(on)
  await startWithShell($)
  await startRun($, clock)

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /未讀/ })).toBeFalsy()
  await ui.unmount()

  // The run ends, before any turn about it: the reply is unread now, not lost.
  await $.prompt.submit({
    text: `<task-notification>${RUN_DONE}</task-notification>`,
    origin: { kind: 'task-notification' },
    wait: false,
  })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '未讀 1' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /背景執行中/ })).toBeFalsy()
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

  // The person's turn ends while a shell still runs: not done yet, nothing told.
  await clock.advance(1_000)
  await $.prompt.submit({ text: 'build the report', origin: { kind: 'composer' }, wait: false })
  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  await $.session.state({ status: 'idle' })
  await told($)
  expect(posts).toHaveLength(0)

  // The shell reports back finished: the turn about it is awaited, not told twice.
  await $.prompt.submit({
    text: '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>',
    origin: { kind: 'task-notification' },
    wait: false,
  })
  await told($)
  expect(posts).toHaveLength(0)
  // No turn comes of it: the held finish tells itself half a minute on.
  await clock.advance(31_000)
  await told($)
  expect(posts.map(p => p.content)).toEqual(['✅ Claude 任務完成：build the report'])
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
  // The reply that started the run ends while the run goes on: nothing told.
  await startRun($, clock)
  await told($)
  expect(posts).toHaveLength(0)

  // A phase ends and Claude answers it while the run goes on: nothing told.
  await noticeTurn($, clock, PHASE_DONE)
  await told($)
  expect(posts).toHaveLength(0)

  // The run ends, and so does the turn about it: one message for all of it.
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts.map(p => p.content)).toEqual(['✅ Claude 任務完成：run the ten phases'])
})

test('with the option off, Discord hears nothing', { options: { discordNotify: false } }, async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts).toHaveLength(0)
  // The option rules: the pane offers no switch.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'discord' })).toBeFalsy()
  await ui.unmount()
})

test('with no label, a message names no computer', async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts).toHaveLength(1)
  expect(posts[0]?.content.startsWith('✅ Claude')).toBe(true)
  expect(posts[0]?.username).toBeUndefined()
})

test('a label names the computer in each message and as its sender', { options: { discordLabel: '電腦B' } }, async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await told($)
  expect(posts.map(p => p.content)).toEqual([
    '✅ [電腦B] Claude 任務完成：run the ten phases',
    '⏸️ [電腦B] Claude 正在等你回應：run the ten phases（等你核准權限）',
  ])
  expect(posts.map(p => p.username)).toEqual(['Claude Code (電腦B)', 'Claude Code (電腦B)'])
  expect(posts[0]?.allowed_mentions).toEqual({ parse: [] })
})

test('a label Discord refuses as a sender name stays in the text alone', { options: { discordLabel: 'my discord box' } }, async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts[0]?.content.startsWith('✅ [my discord box] Claude')).toBe(true)
  expect(posts[0]?.username).toBeUndefined()
})

/** The color of the dot the pane's Discord switch leads with. */
function discordDot(button: { children: unknown[] } | undefined): unknown {
  const dot = button?.children[0] as { type?: string; props?: { color?: unknown } } | undefined
  return dot?.type === 'Text' ? dot.props?.color : undefined
}

test("the pane's Discord switch turns telling off and on", async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL })
  await startWithShell($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // A green dot on, a red one off; the label still says which in words.
  const label = async () => (await ui.find({ key: 'discord' }))?.props.label
  const dot = async () => discordDot(await ui.find({ key: 'discord' }))
  expect((await ui.find({ key: 'discord' }))?.text).toBe('● Discord 通知')
  expect(await label()).toBe('Discord 通知：開')
  expect(await dot()).toBe('success')

  // Off: a finished run is not told.
  await ui.press({ key: 'discord' })
  expect(await label()).toBe('Discord 通知：關')
  expect(await dot()).toBe('error')
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts).toHaveLength(0)

  // On again: what ended while it was off is not told late; the next finish is.
  await ui.press({ key: 'discord' })
  expect(await label()).toBe('Discord 通知：開')
  expect(await dot()).toBe('success')
  await told($)
  expect(posts).toHaveLength(0)
  await clock.advance(1_000)
  await $.prompt.submit({ text: 'one more', origin: { kind: 'composer' }, wait: false })
  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  await $.session.state({ status: 'idle' })
  await told($)
  expect(posts.map(p => p.content)).toEqual(['✅ Claude 任務完成：run the ten phases'])
  await ui.unmount()
})

test('a Discord switch another session turned off holds here too', async ($, on) => {
  const { clock, posts } = engine(on, { webhook: HOOK_URL, records: { 'pref:discord': false } })
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts).toHaveLength(0)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'discord' }))?.props.label).toBe('Discord 通知：關')
  expect(discordDot(await ui.find({ key: 'discord' }))).toBe('error')
  await ui.unmount()
})

test('with no webhook on file, nothing is sent', async ($, on) => {
  const { clock, posts } = engine(on)
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts).toHaveLength(0)
})

test('a file that names some other address is never sent to', async ($, on) => {
  const { clock, posts } = engine(on, { webhook: 'https://example.com/api/webhooks/1/test' })
  await startWithShell($)
  await startRun($, clock)
  await noticeTurn($, clock, RUN_DONE)
  await told($)
  expect(posts).toHaveLength(0)
})

// ---------------------------------------------------------------- the quota section

/** A quota row's figures: the five-hour share, then the week's. */
const shares = (fiveHour: number, week: number) =>
  new RegExp(`^已使用\\s+${fiveHour}% · 週\\s+${week}%$`)

test('the quota section shows Claude and agy, each bar filled by its five-hour share', async ($, on) => {
  const { clock, runs } = engine(on, { rateLimits: CLAUDE_LIMITS, agy: AGY_OUT })
  await startWithShell($)
  await clock.advance(5_000)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: '額度' })).toBeTruthy()
    // agy counts what is left; the pane counts what is used, as Claude's does.
    expect(await ui.find({ type: 'Text', text: shares(12, 40) })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: shares(0, 67) })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: shares(13, 39) })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /agy Gemini/ })).toBeTruthy()
    // agy's "Claude and GPT models" goes by Claude alone: it has no GPT model any more.
    expect(await ui.find({ type: 'Text', text: /agy Claude$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /GPT/ })).toBeFalsy()
    expect((await ui.find({ key: 'bar:claude:Claude' }))?.props.width).toBe('12%')
    expect((await ui.find({ key: 'bar:agy:agy Claude' }))?.props.width).toBe('13%')
    // Nothing used, nothing filled.
    expect(await ui.find({ key: 'bar:agy:agy Gemini' })).toBeFalsy()
    // Beside the title: when agy was last read.
    expect(await ui.find({ type: 'Text', text: /^上次更新: \d\d\/\d\d \d\d:\d\d$/ })).toBeTruthy()
    // At each row's right end, when its week starts over, in local time.
    const resetOf = async (key: string) => (await ui.find({ key }))?.text
    expect(await resetOf('reset:claude:Claude')).toBe(clockAt(Date.parse('2027-01-20T00:00:00Z')))
    expect(await resetOf('reset:agy:agy Gemini')).toBe(clockAt(Date.parse('2027-01-20T06:26:58Z')))
    expect(await resetOf('reset:agy:agy Claude')).toBe(clockAt(Date.parse('2027-01-21T16:23:18Z')))
    // The column goes unnamed: the time after the week's share says what it is.
    expect(await ui.find({ type: 'Text', text: '週重置' })).toBeFalsy()
    // Below every session.
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(texts.indexOf('額度')).toBeGreaterThan(texts.indexOf('等你回應 1'))
    expect(texts.indexOf('額度')).toBeGreaterThan(texts.indexOf('沒有回應 1'))
    await ui.unmount()
  }
  // agy ran once, by its name on the PATH.
  expect(runs).toEqual([['agy', 'usage']])
})

test('every quota row has two lines at any width: name and figures, then the bar and the reset', async ($, on) => {
  const { clock } = engine(on, { rateLimits: CLAUDE_LIMITS, agy: AGY_OUT })
  await startWithShell($)
  await clock.advance(5_000)

  const at = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns } })
    const track = await ui.find({ key: 'track:claude:Claude' })
    const figures = await ui.find({ type: 'Text', text: shares(12, 40) })
    const reset = await ui.find({ key: 'reset:claude:Claude' })
    await ui.unmount()
    return { track, figures, reset }
  }
  // Wide or narrow, the same: the bar on the second line, set in under the name, growing up to the reset.
  for (const bodyColumns of [120, 80, 40]) {
    const row = await at(bodyColumns)
    expect(row.figures).toBeTruthy()
    expect(row.track?.props.flexGrow).toBe(1)
    expect(row.track?.props.marginLeft).toBe(2)
    expect(row.reset?.props.minWidth).toBe(8)
    // Darker than the theme's gray, so the filled stretch stands out.
    expect(row.track?.props.backgroundColor).toBe('#707070')
  }
})

test('a week past its reset says no reset until it is read again, and keeps the column', async ($, on) => {
  const { clock } = engine(on, {
    rateLimits: [
      { kind: 'five_hour', percentUsed: 12, resetsAt: '2027-01-15T10:00:00Z' },
      // The week starts over a minute on.
      { kind: 'seven_day', percentUsed: 40, resetsAt: new Date(NOW + 60_000).toISOString() },
    ],
    agy: AGY_OUT,
  })
  await startWithShell($)
  await clock.advance(5_000)
  await clock.advance(2 * 60_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: shares(12, 0) })).toBeTruthy()
  // The column stays, empty, so the rows stay lined up; agy's resets are still ahead.
  const claude = await ui.find({ key: 'reset:claude:Claude' })
  expect(claude?.props.minWidth).toBe(8)
  expect(claude?.text ?? '').toBe('')
  expect(await ui.find({ type: 'Text', text: clockAt(NOW + 60_000) })).toBeFalsy()
  expect((await ui.find({ key: 'reset:agy:agy Gemini' }))?.text).toBe(clockAt(Date.parse('2027-01-20T06:26:58Z')))
  await ui.unmount()
})

test('with no reset ahead in any row, there is no reset column', async ($, on) => {
  const { clock } = engine(on, {})
  await startWithShell($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '還沒有讀數' })).toBeTruthy()
  expect(await ui.find({ key: 'reset:claude:Claude' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '週重置' })).toBeFalsy()
  await ui.unmount()
})

test('agy is read every 15 minutes, and not while a reading in the store is fresh', SIMULATES_LONG, async ($, on) => {
  const { clock, runs } = engine(on, {
    agy: AGY_OUT,
    records: {
      // Another session's reading, ten minutes old.
      'quota:agy': {
        lines: [
          { source: 'agy', name: 'agy Gemini', fiveHour: { used: 5, resetsAt: 0 }, week: { used: 50, resetsAt: 0 } },
          // An earlier version's name for the group.
          { source: 'agy', name: 'agy Claude/GPT', fiveHour: { used: 7, resetsAt: 0 }, week: { used: 70, resetsAt: 0 } },
        ],
        readAt: NOW - 10 * 60_000,
        retryAt: NOW + 20 * 60_000,
      },
    },
  })
  await startWithShell($)
  await clock.advance(5_000)
  const before = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await before.find({ type: 'Text', text: shares(5, 50) })).toBeTruthy()
  expect(await before.find({ type: 'Text', text: shares(7, 70) })).toBeTruthy()
  // Said the new way at once, not only once agy is read again.
  expect(await before.find({ type: 'Text', text: /agy Claude$/ })).toBeTruthy()
  expect(await before.find({ type: 'Text', text: /GPT/ })).toBeFalsy()
  await before.unmount()
  expect(runs).toEqual([])

  // Due twenty minutes on, then every 15 minutes after that.
  await clock.advance(20 * 60_000)
  expect(runs).toHaveLength(1)
  const after = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await after.find({ type: 'Text', text: shares(13, 39) })).toBeTruthy()
  await after.unmount()
  await clock.advance(14 * 60_000)
  expect(runs).toHaveLength(1)
  await clock.advance(60_000 + 5_000)
  expect(runs).toHaveLength(2)
})

test('a failed agy read says so, and is tried again five minutes on', async ($, on) => {
  const { clock, runs } = engine(on)
  await startWithShell($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '讀不到額度' })).toBeTruthy()
  await ui.unmount()
  expect(runs).toHaveLength(1)

  await clock.advance(4 * 60_000)
  expect(runs).toHaveLength(1)
  await clock.advance(60_000 + 5_000)
  expect(runs).toHaveLength(2)
})

test('on Windows agy runs through a windowless launcher, built once from the source the mod ships', async ($, on) => {
  const { clock, runs, envs } = engine(on, { agy: AGY_OUT, windows: {} })
  await startWithShell($)
  await clock.advance(5_000)
  expect(runs).toHaveLength(2)
  const [build, read] = runs
  // A read checks for no agy update: the updater's console would flash a window up.
  expect(envs[1]).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
  expect(build?.slice(0, 5)).toEqual([
    'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    '/nologo',
    '/target:winexe',
    '/optimize+',
    `/out:${LAUNCHER}`,
  ])
  // Built from the source in the mod's own folder.
  expect(build?.[5]?.endsWith('\\tools\\quiet.cs')).toBe(true)
  expect(read).toEqual([LAUNCHER, 'agy', 'usage'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: shares(13, 39) })).toBeTruthy()
  await ui.unmount()

  // The next read uses the launcher as built: no second build.
  await clock.advance(15 * 60_000 + 5_000)
  expect(runs.slice(2)).toEqual([[LAUNCHER, 'agy', 'usage']])
})

test('a launcher built before is used as it is, and agy off the PATH is run where it installs itself', async ($, on) => {
  const { clock, runs } = engine(on, { agy: AGY_OUT, windows: { built: true, agyOnPath: false } })
  await startWithShell($)
  await clock.advance(5_000)
  expect(runs).toEqual([
    [LAUNCHER, 'agy', 'usage'],
    [LAUNCHER, 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe', 'usage'],
  ])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: shares(13, 39) })).toBeTruthy()
  await ui.unmount()
})

test('on Windows with no C# compiler, agy runs as it is', async ($, on) => {
  const { clock, runs, envs } = engine(on, { agy: AGY_OUT, windows: { csc: false } })
  await startWithShell($)
  await clock.advance(5_000)
  expect(runs).toEqual([['agy', 'usage']])
  // Run as it is, it still checks for no update.
  expect(envs).toEqual([{ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: shares(13, 39) })).toBeTruthy()
  await ui.unmount()
})

test("Claude's quota follows the windows each response reports, and starts over at its reset", async ($, on) => {
  const { clock } = engine(on, { agy: AGY_OUT })
  await startWithShell($)
  await clock.advance(5_000)
  const before = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Off a subscription, or before the first response, there is nothing to show.
  expect(await before.find({ type: 'Text', text: '還沒有讀數' })).toBeTruthy()
  await before.unmount()

  await $.session.measure({
    context: { window: 200_000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 97, resetsAt: '2027-01-15T08:10:00Z' },
      { kind: 'seven_day', percentUsed: 55, resetsAt: '2027-01-20T00:00:00Z' },
    ],
    changed: ['rateLimits'],
  })
  await clock.advance(5_000)
  const after = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await after.find({ type: 'Text', text: shares(97, 55) })).toBeTruthy()
  await after.unmount()

  // The five-hour window starts over at 08:10, though no response says so yet.
  await clock.advance(10 * 60_000)
  const reset = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await reset.find({ type: 'Text', text: shares(0, 55) })).toBeTruthy()
  await reset.unmount()
})

test('a surface without panes gets the quota in its text too', async ($, on) => {
  const { clock } = engine(on, { isPlaced: false, rateLimits: CLAUDE_LIMITS, agy: AGY_OUT })
  await $.session.start({ cwd: 'C:/work/mod', surface: 'desktop', isInteractive: true })
  await clock.advance(5_000)
  const ran = await $.command.run(RUN)
  expect(ran.text).toMatch(
    /額度（上次更新: \d\d\/\d\d \d\d:\d\d）\nAgent\n- Claude：已使用 12% · 週 40% · 週重置 \d\d\/\d\d \d\d:\d\d\n- agy Gemini：已使用 0% · 週 67% · 週重置 \d\d\/\d\d \d\d:\d\d\n- agy Claude：已使用 13% · 週 39% · 週重置 \d\d\/\d\d \d\d:\d\d/,
  )
})

// ---------------------------------------------------------------- the Colab section

/** A moment as the pane writes it, in local time: `01/15 16:00`. */
function clockAt(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** The shell line the mod runs `colab usage` with. */
const COLAB_LINE = 'export PATH=$HOME/.local/bin:$PATH; exec colab usage </dev/null'

/** What `colab usage` prints. */
const COLAB_OUT = [
  'Current balance: 1,234.50 compute units',
  'Usage rate: 1.84/hr',
  'Active assignments: 1',
  '',
].join('\n')

/** What colab prints when its sign-in has gone stale, its input closed. */
const COLAB_SIGN_IN = {
  exitCode: 1,
  stderr: [
    '',
    'To authorize colab-cli, visit this URL in any browser:',
    '',
    '  https://accounts.google.com/o/oauth2/auth?response_type=code',
    '',
    'After approving, Google will display an authorization code.',
    'Enter the authorization code: EOFError',
  ].join('\n'),
}

test('below the quota, a Colab section shows the compute units colab gives', async ($, on) => {
  const { clock, colabRuns } = engine(on, {
    rateLimits: CLAUDE_LIMITS,
    agy: AGY_OUT,
    colab: { stdout: COLAB_OUT },
  })
  await startWithShell($)
  await clock.advance(5_000)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /Colab$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '餘額 1234.50 · 執行中 1 台' })).toBeTruthy()
    // Under the quota's title, two parts: the agents, then the compute, after every agent row.
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    const at = (text: string) => texts.indexOf(text)
    expect(at('Agent')).toBeGreaterThan(at('額度'))
    expect(texts.findIndex(t => /Claude$/.test(t))).toBeGreaterThan(at('Agent'))
    expect(at('算力')).toBeGreaterThan(texts.findIndex(t => /agy Claude$/.test(t)))
    expect(texts.findIndex(t => /Colab$/.test(t))).toBeGreaterThan(at('算力'))
    // One update time for both parts, on the title's line, at its right.
    expect(texts.filter(t => t.startsWith('上次更新'))).toHaveLength(1)
    expect(texts[at('額度') + 1]).toMatch(/^上次更新: \d\d\/\d\d \d\d:\d\d$/)
    expect((await ui.find({ key: 'quota:head' }))?.props.justifyContent).toBe('space-between')
    await ui.unmount()
  }
  // Run once by the shell, its input closed so a stale sign-in cannot wait for a code.
  expect(colabRuns).toEqual([{ argv: ['sh', '-c', COLAB_LINE], stdin: '' }])

  // Every 15 minutes after that, by one session alone.
  await clock.advance(14 * 60_000)
  expect(colabRuns).toHaveLength(1)
  await clock.advance(60_000 + 5_000)
  expect(colabRuns).toHaveLength(2)
})

test('an account with nothing running says no runtime', async ($, on) => {
  const out = 'Current balance: 200.00 compute units\nUsage rate: 0.00/hr\nActive assignments: 0\n'
  const { clock } = engine(on, { agy: AGY_OUT, colab: { stdout: out } })
  await startWithShell($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '餘額 200.00' })).toBeTruthy()
  await ui.unmount()
})

test('on Windows colab runs in WSL, through the windowless launcher', async ($, on) => {
  const { clock, colabRuns } = engine(on, {
    agy: AGY_OUT,
    colab: { stdout: COLAB_OUT },
    windows: { built: true },
  })
  await startWithShell($)
  await clock.advance(5_000)
  expect(colabRuns.map(r => r.argv)).toEqual([
    [LAUNCHER, 'C:\\Windows\\System32\\wsl.exe', '--exec', 'sh', '-c', COLAB_LINE],
  ])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '餘額 1234.50 · 執行中 1 台' })).toBeTruthy()
  await ui.unmount()
})

test('the Colab row is one line at any width, as an agent row\'s first', async ($, on) => {
  const { clock } = engine(on, { rateLimits: CLAUDE_LIMITS, agy: AGY_OUT, colab: { stdout: COLAB_OUT } })
  await startWithShell($)
  await clock.advance(5_000)
  const at = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns } })
    const row = await ui.find({ key: 'colab:row' })
    const figures = await ui.find({ type: 'Text', text: '餘額 1234.50 · 執行中 1 台' })
    await ui.unmount()
    return { direction: row?.props.flexDirection, hasFigures: Boolean(figures) }
  }
  // It has no bar, so no second line: its name, and its figures at the right, however narrow.
  for (const bodyColumns of [80, 34, 28, 20]) {
    expect(await at(bodyColumns)).toEqual({ direction: 'row', hasFigures: true })
  }
})

test('with no colab on the machine there is no Colab section, and it is asked again only hourly', SIMULATES_LONG, async ($, on) => {
  const { clock, colabRuns } = engine(on, { rateLimits: CLAUDE_LIMITS, agy: AGY_OUT })
  await startWithShell($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '算力' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /Colab$/ })).toBeFalsy()
  // The agents' part stands as it is.
  expect(await ui.find({ type: 'Text', text: 'Agent' })).toBeTruthy()
  await ui.unmount()
  const ran = await $.command.run(RUN)
  expect(ran.text ?? '').not.toMatch(/Colab/)
  expect(colabRuns).toHaveLength(1)

  await clock.advance(30 * 60_000)
  expect(colabRuns).toHaveLength(1)
  await clock.advance(30 * 60_000 + 5_000)
  expect(colabRuns).toHaveLength(2)
})

test('a stale Colab sign-in is said as such, and colab is asked again at the next agy read', async ($, on) => {
  const { clock, colabRuns } = engine(on, { agy: AGY_OUT, colab: COLAB_SIGN_IN })
  await startWithShell($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '算力' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '需要重新登入 Colab' })).toBeTruthy()
  await ui.unmount()

  // No timer of its own: agy read fine, so both are read again 15 minutes on.
  await clock.advance(14 * 60_000)
  expect(colabRuns).toHaveLength(1)
  await clock.advance(60_000 + 5_000)
  expect(colabRuns).toHaveLength(2)
})

test('Colab is read with agy, on one schedule, so the quota has one update time', SIMULATES_LONG, async ($, on) => {
  const { clock, runs, colabRuns } = engine(on, {
    agy: AGY_OUT,
    colab: { stdout: COLAB_OUT },
    records: {
      // An older version's Colab reading, with a schedule of its own: not followed any more.
      'quota:colab': { balance: 88.5, readAt: NOW - 60_000, retryAt: NOW + 60 * 60_000 },
    },
  })
  await startWithShell($)
  await clock.advance(5_000)
  // agy was due, so Colab was read with it, its own schedule notwithstanding.
  expect(runs).toHaveLength(1)
  expect(colabRuns).toHaveLength(1)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const stamps = (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => t.startsWith('上次更新'))
  // The time of this read (08:00), not the older Colab reading's (07:59).
  expect(stamps).toEqual([`上次更新: ${clockAt(NOW)}`])
  await ui.unmount()

  // Every read after that reads both.
  for (const reads of [2, 3, 4]) {
    await clock.advance(15 * 60_000 + 5_000)
    expect(runs).toHaveLength(reads)
    expect(colabRuns).toHaveLength(reads)
  }
})

test('while agy fails, Colab is read again with it five minutes on', async ($, on) => {
  const { clock, runs, colabRuns } = engine(on, { colab: { stdout: COLAB_OUT } })
  await startWithShell($)
  await clock.advance(5_000)
  expect(colabRuns).toHaveLength(1)
  await clock.advance(4 * 60_000)
  expect(colabRuns).toHaveLength(1)
  await clock.advance(60_000 + 5_000)
  expect(runs).toHaveLength(2)
  expect(colabRuns).toHaveLength(2)
})

test('a Colab read that fails after one that worked says so in place of the figures', async ($, on) => {
  const { clock } = engine(on, {
    agy: AGY_OUT,
    colab: { exitCode: 1, stderr: 'network unreachable' },
    records: {
      // Another session's reading, due again.
      'quota:colab': { balance: 150, perHour: 0, active: 0, readAt: NOW - 20 * 60_000, retryAt: NOW - 1 },
    },
  })
  await startWithShell($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '讀不到 Colab 額度' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^餘額/ })).toBeFalsy()
  await ui.unmount()
})

test('a fresh Colab reading in the store is shown without running colab', async ($, on) => {
  const { clock, colabRuns } = engine(on, {
    agy: AGY_OUT,
    colab: { stdout: COLAB_OUT },
    records: {
      // Another session read both a minute ago: the next read is due 14 minutes on.
      'quota:agy': { lines: [], readAt: NOW - 60_000, retryAt: NOW + 14 * 60_000 },
      'quota:colab': { balance: 88.5, perHour: 0, active: 0, readAt: NOW - 60_000 },
    },
  })
  await startWithShell($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '餘額 88.50' })).toBeTruthy()
  await ui.unmount()
  expect(colabRuns).toEqual([])
})

test('a surface without panes gets the Colab units in its text too', async ($, on) => {
  const { clock } = engine(on, {
    isPlaced: false,
    rateLimits: CLAUDE_LIMITS,
    agy: AGY_OUT,
    colab: { stdout: COLAB_OUT },
  })
  await $.session.start({ cwd: 'C:/work/mod', surface: 'desktop', isInteractive: true })
  await clock.advance(5_000)
  const ran = await $.command.run(RUN)
  expect(ran.text).toMatch(
    /- agy Claude：已使用 13% · 週 39% · 週重置 \d\d\/\d\d \d\d:\d\d\n算力\n- Colab：餘額 1234.50 · 執行中 1 台\n/,
  )
})

// ---------------------------------------------------------------- the person's list of skills

const SKILL_LIST = [
  '# Skill list',
  '',
  '| Not | a skill |',
  '',
  '## 前端與設計',
  '',
  '| Skill | 作者 | 功能 |',
  '| --- | --- | --- |',
  '| frontend-design | Anthropic | 視覺設計指引 |',
  '| [ui-ux-pro-max-skill](https://example.com/x) | nextlevelbuilder | 設計系統 |',
  '| diagram-design | cathrynlavery | 畫圖 |',
  '',
  '## 文件',
  '',
  '| Skill | 作者 | 功能 |',
  '| :-- | :-- | :-- |',
  '| dataviz | Anthropic | 圖表 |',
  '| docx | Anthropic | Word |',
  '',
  '## 開發流程',
  '',
  '| Skill | 作者 | 功能 |',
  '| --- | --- | --- |',
  '| superpowers | obra | 合集 |',
  '',
].join('\r\n')

/** What this session has: two listed, one not on the list, and two that ship with Claude. */
const INSTALLED = [
  'userSettings|frontend-design',
  'userSettings|ui-ux-pro-max',
  'userSettings|paper-digest',
  'built-in|dataviz',
  'syncedSkills|docx',
]

test('below the compute units, the listed skills that are installed, less those that ship with Claude', async ($, on) => {
  const { clock, listReads } = engine(on, { skillList: SKILL_LIST, installed: INSTALLED, colab: { stdout: COLAB_OUT }, agy: AGY_OUT })
  await startQuiet($)
  await clock.advance(5_000)
  // The page on GitHub is read as the file it shows.
  expect(listReads).toEqual(['https://raw.githubusercontent.com/yenlin1278/public/main/skill_list.md'])

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    const from = texts.indexOf('Skill')
    expect(from).toBeGreaterThan(texts.indexOf('算力'))
    // Nested texts are found apart too; the rows are those that name something.
    expect(texts.slice(from).filter(t => t !== '●')).toEqual([
      'Skill',
      '已裝 2',
      '● frontend-design',
      '● ui-ux-pro-max-skill',
    ])
    await ui.unmount()
  }
})

test('a listed collection counts as installed when its plugin is', async ($, on) => {
  const { clock } = engine(on, { skillList: SKILL_LIST, installed: ['plugin|superpowers:brainstorming|superpowers'] })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'skill:superpowers' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '已裝 1' })).toBeTruthy()
  await ui.unmount()
})

test('with none of the listed skills installed, or no list to read, the section says so', async ($, on) => {
  const { clock, setSkillList, listReads } = engine(on, { installed: ['userSettings|paper-digest'] })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '讀不到 skill 清單' })).toBeTruthy()

  // Tried again two minutes on.
  setSkillList(SKILL_LIST)
  await clock.advance(2 * 60_000 + 5_000)
  expect(listReads).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: '讀不到 skill 清單' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '清單裡的 skill 都還沒安裝' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^已裝/ })).toBeFalsy()
  await ui.unmount()
})

test('the list is read every 15 minutes, and one that fails leaves the last one standing', SIMULATES_LONG, async ($, on) => {
  const { clock, listReads, setSkillList } = engine(on, { skillList: SKILL_LIST, installed: INSTALLED })
  await startQuiet($)
  await clock.advance(5_000)
  await clock.advance(14 * 60_000)
  expect(listReads).toHaveLength(1)
  setSkillList(undefined)
  await clock.advance(60_000 + 5_000)
  expect(listReads).toHaveLength(2)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'skill:frontend-design' })).toBeTruthy()

  // The list grows by one installed here.
  setSkillList(`${SKILL_LIST}\n## 論文\n\n| Skill |\n| --- |\n| paper-digest |\n`)
  await clock.advance(2 * 60_000 + 5_000)
  expect(await ui.find({ key: 'skill:paper-digest' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '已裝 3' })).toBeTruthy()
  await ui.unmount()
})

test('a list another session read is used without reading it again, in the text summary too', async ($, on) => {
  const { clock, listReads } = engine(on, {
    isPlaced: false,
    installed: INSTALLED,
    records: {
      'skills:names': {
        from: 'https://raw.githubusercontent.com/yenlin1278/public/main/skill_list.md',
        skills: ['frontend-design', 'ui-ux-pro-max-skill', 'graphify'],
        readAt: NOW - 60_000,
        retryAt: NOW + 14 * 60_000,
      },
    },
  })
  await $.session.start({ cwd: 'C:/work/mod', surface: 'desktop', isInteractive: true })
  await clock.advance(5_000)
  const ran = await $.command.run(RUN)
  expect(ran.text).toContain('\n\nSkill\n- frontend-design\n- ui-ux-pro-max-skill\n')
  expect(listReads).toHaveLength(0)
})

test('with no address set there is no Skill section', { options: { skillList: '' } }, async ($, on) => {
  const { clock, listReads } = engine(on, { skillList: SKILL_LIST, installed: INSTALLED })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'skills' })).toBeFalsy()
  expect(listReads).toHaveLength(0)
  await ui.unmount()
})

// ---------------------------------------------------------------- sessions elsewhere

test('cloud sessions and other computers\' sessions get a section of their own, below this machine\'s', async ($, on) => {
  const { clock } = engine(on, { listing: remoteOn() })
  await startQuiet($)
  await clock.advance(5_000)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: '雲端與其他電腦 2' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'Chat on desktop-a1b2c3' })).toBeTruthy()
    // Where each runs, and its state in words, as the rows elsewhere have no section of their own.
    expect(await ui.find({ type: 'Text', text: '雲端' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'Remote Control' })).toBeTruthy()
    expect(await ui.find({ key: 'remote:session_cloud1' })).toBeTruthy()
    // This computer's own, a session here by its title, and a peer here are not listed again.
    expect(await ui.find({ type: 'Text', text: /my-pc/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /a peer here/ })).toBeFalsy()
    expect(await ui.find({ key: 'remote:session_fix_the_parser' })).toBeFalsy()
    expect(await ui.find({ key: 'remote:session_Chat_on_my_pc' })).toBeFalsy()
    expect(await ui.find({ key: 'remote:session_a_peer_here' })).toBeFalsy()
    // Below this machine's sessions, above the quota.
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(texts.indexOf('雲端與其他電腦 2')).toBeGreaterThan(texts.indexOf('等你回應 1'))
    expect(texts.indexOf('雲端與其他電腦 2')).toBeLessThan(texts.indexOf('額度'))
    // Running first, then idle.
    expect(texts.indexOf('Chat on desktop-a1b2c3')).toBeLessThan(texts.indexOf('plan the paper'))
    await ui.unmount()
  }
})

test('with Remote Control off, the section says what it takes to see them', async ($, on) => {
  const { clock } = engine(on)
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '雲端與其他電腦' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '要有一個開著 Remote Control 的 session 才看得到' })).toBeTruthy()
  await ui.unmount()
})

test('they are listed every 30 seconds; a session with Remote Control off leaves it to the others for two minutes', async ($, on) => {
  const { clock, listings, setListing } = engine(on, { listing: remoteOn() })
  await startQuiet($)
  // Once as the session starts.
  await clock.advance(1_000)
  expect(listings).toHaveLength(1)
  await clock.advance(28_000)
  expect(listings).toHaveLength(1)
  await clock.advance(6_000)
  expect(listings).toHaveLength(2)

  // Remote Control turned off here: listed once more, then left alone.
  setListing(REMOTE_OFF)
  await clock.advance(30_000)
  expect(listings).toHaveLength(3)
  await clock.advance(110_000)
  expect(listings).toHaveLength(3)
  await clock.advance(10_000)
  expect(listings).toHaveLength(4)
})

test('a fresh listing in the store is shown without listing again', async ($, on) => {
  const { clock, listings } = engine(on, {
    listing: remoteOn(),
    records: {
      // Another session's listing, ten seconds old.
      'remote:sessions': {
        sessions: [{ id: 'c1', name: 'cloud one', kind: 'cloud', status: 'idle', since: 0 }],
        readAt: NOW - 10_000,
        retryAt: NOW + 20_000,
      },
    },
  })
  await startQuiet($)
  await clock.advance(5_000)
  expect(listings).toHaveLength(0)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'cloud one' })).toBeTruthy()
  await ui.unmount()
})

test('a listing nobody has brought up to date for two minutes is not shown', async ($, on) => {
  const { clock } = engine(on, {
    records: {
      'remote:sessions': {
        sessions: [{ id: 'c1', name: 'cloud one', kind: 'cloud', status: 'idle', since: 0 }],
        readAt: NOW - 10 * 60_000,
        retryAt: NOW + 60_000,
        error: 'off',
      },
    },
  })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'cloud one' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '要有一個開著 Remote Control 的 session 才看得到' })).toBeTruthy()
  await ui.unmount()
})

test('a session elsewhere that waits counts in the lead; one that stops running says when it finished', async ($, on) => {
  const { clock, setListing } = engine(on, { listing: remoteOn('waiting', 'idle') })
  await startQuiet($)
  await clock.advance(5_000)
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The session here that waits, and the cloud one.
  expect(await ui.find({ type: 'Text', text: '2 個等你回應' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '等你回應' })).toBeTruthy()
  await ui.unmount()

  // The other computer's starts running at the next listing (30 seconds on),
  // runs a while, and stops.
  setListing(remoteOn('idle', 'busy'))
  await clock.advance(60_000)
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '已跑 35s' })).toBeTruthy()
  // The cloud one no longer waits.
  expect(await ui.find({ type: 'Text', text: /2 個等你回應/ })).toBeFalsy()
  await ui.unmount()
  setListing(remoteOn('idle', 'idle'))
  await clock.advance(32_000)
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: `${clockAt(NOW + 90_000)} 完成` })).toBeTruthy()
  await ui.unmount()
})

test('the listing is read from its text lines when it has no rows', async ($, on) => {
  const { clock } = engine(on, {
    listing: {
      listing: [
        'This session is mod work [0f0f0f] — the name other sessions use to message it.',
        '',
        'Peer sessions (3):',
        '  plan the paper [1a2b3c]  ·  cloud  ·  idle',
        '  Chat on desktop-a1b2c3 [4d5e6f]  ·  Remote Control  ·  idle',
        '  Chat on MY-PC [7a8b9c]  ·  Remote Control  ·  idle',
      ].join('\n'),
    },
  })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '雲端與其他電腦 2' })).toBeTruthy()
  expect(await ui.find({ key: 'remote:1a2b3c' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /MY-PC/ })).toBeFalsy()
  await ui.unmount()
})

test('a listing the session refuses says so, and is left to the other sessions for ten minutes', async ($, on) => {
  const { clock, listings } = engine(on, { listing: 'deny' })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'Claude Code 不讓 mod 列出這些 session' })).toBeTruthy()
  await ui.unmount()
  await clock.advance(9 * 60_000)
  expect(listings).toHaveLength(1)
  await clock.advance(60_000 + 5_000)
  expect(listings).toHaveLength(2)
})

test('a surface without panes gets the sessions elsewhere in its text too', async ($, on) => {
  const { clock } = engine(on, { isPlaced: false, listing: remoteOn() })
  await $.session.start({ cwd: 'C:/work/mod', surface: 'desktop', isInteractive: true })
  await clock.advance(5_000)
  const ran = await $.command.run(RUN)
  expect(ran.text).toContain(
    '雲端與其他電腦\n- Chat on desktop-a1b2c3（Remote Control）：執行中\n- plan the paper（雲端）：閒置',
  )
})

test('an idle session elsewhere can be hidden, stays hidden through the next listings, and is put back from the hidden page', async ($, on) => {
  const { clock } = engine(on, { listing: remoteOn('idle', 'busy') })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  // As here: only one doing nothing at all can be hidden.
  expect(await ui.find({ key: 'hide:session_cloud1' })).toBeTruthy()
  expect(await ui.find({ key: 'hide:session_rc1' })).toBeFalsy()
  await ui.press({ key: 'hide:session_cloud1' })
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: '雲端與其他電腦 1' })).toBeTruthy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')

  // Listed again, still idle: still hidden, not forgotten as a session gone.
  await clock.advance(65_000)
  await $.command.run(RUN)
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeFalsy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')

  // On the hidden page, faint, with its button to put it back.
  await ui.press({ key: 'hidden-list' })
  expect(await ui.find({ type: 'Text', text: '已隱藏 (1)' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeTruthy()
  await ui.press({ key: 'unhide:session_cloud1' })
  expect(await ui.find({ type: 'Text', text: /沒有隱藏的 session/ })).toBeTruthy()
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '雲端與其他電腦 2' })).toBeTruthy()
  await ui.unmount()
})

test('a hidden session elsewhere comes back once a listing sees its state change', async ($, on) => {
  const { clock, setListing } = engine(on, { listing: remoteOn('idle', 'busy') })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'hide:session_cloud1' })
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeFalsy()

  setListing(remoteOn('busy', 'busy'))
  await clock.advance(36_000)
  await $.command.run(RUN)
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeTruthy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (0)')
  await ui.unmount()
})

test('an offline session elsewhere can be hidden, and stays hidden until it runs again', async ($, on) => {
  const { clock, setListing } = engine(on, { listing: remoteOn('busy', 'offline') })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const name = 'Chat on desktop-a1b2c3'
  expect(await ui.find({ type: 'Text', text: '離線' })).toBeTruthy()
  await ui.press({ key: 'hide:session_rc1' })
  expect(await ui.find({ type: 'Text', text: name })).toBeFalsy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')

  // Its computer comes back, then goes again: nothing it did, so still hidden.
  for (const status of ['idle', 'offline']) {
    setListing(remoteOn('busy', status))
    await clock.advance(36_000)
    await $.command.run(RUN)
    expect(await ui.find({ type: 'Text', text: name })).toBeFalsy()
    expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')
  }

  // It runs: back on the list, with no button to hide it.
  setListing(remoteOn('busy', 'busy'))
  await clock.advance(36_000)
  await $.command.run(RUN)
  expect(await ui.find({ type: 'Text', text: name })).toBeTruthy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (0)')
  expect(await ui.find({ key: 'hide:session_rc1' })).toBeFalsy()
  await ui.unmount()
})

test('a hidden session elsewhere stays hidden when a listing misses it for once', async ($, on) => {
  const { clock, setListing } = engine(on, { listing: remoteOn('idle', 'offline') })
  await startQuiet($)
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'hide:session_cloud1' })
  await ui.press({ key: 'hide:session_rc1' })

  // One listing comes back with neither, the next with both, as before.
  const without = remoteOn()
  without.sections[0]!.rows = without.sections[0]!.rows.filter(r => !/^session_(cloud1|rc1)$/.test(r.id))
  setListing(without)
  await clock.advance(36_000)
  setListing(remoteOn('idle', 'offline'))
  await clock.advance(30_000)
  await $.command.run(RUN)
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: 'Chat on desktop-a1b2c3' })).toBeFalsy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (2)')

  // Missed again, and back at work: on the list.
  setListing(without)
  await clock.advance(30_000)
  setListing(remoteOn('busy', 'offline'))
  await clock.advance(36_000)
  await $.command.run(RUN)
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeTruthy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')
  await ui.unmount()
})

test('a hidden session elsewhere that no listing had for a day is forgotten', async ($, on) => {
  const HOUR = 60 * 60_000
  const gone = { kind: 'cloud', status: 'idle', since: 0 }
  const { clock, setListing } = engine(on, {
    listing: { listing: '', sections: [] },
    records: {
      'pref:hidden-at': { session_cloud1: NOW - 30 * HOUR, session_rc1: NOW - 30 * HOUR },
      'remote:sessions': {
        sessions: [],
        missing: [
          { ...gone, id: 'session_cloud1', name: 'plan the paper', missingSince: NOW - 25 * HOUR },
          { ...gone, id: 'session_rc1', name: 'Chat on desktop-a1b2c3', missingSince: NOW - 23 * HOUR },
        ],
        readAt: NOW - 40_000,
        retryAt: NOW - 10_000,
      },
    },
  })
  await startQuiet($)
  await clock.advance(11_000)
  setListing(remoteOn('idle', 'offline'))
  await clock.advance(36_000)
  await $.command.run(RUN)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The one a day gone is listed anew; the other is hidden still.
  expect(await ui.find({ type: 'Text', text: 'plan the paper' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'Chat on desktop-a1b2c3' })).toBeFalsy()
  expect((await ui.find({ key: 'hidden-list' }))?.text).toBe('已隱藏 (1)')
  await ui.unmount()
})
