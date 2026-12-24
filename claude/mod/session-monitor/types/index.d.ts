/** One piece of background work a session started that still runs: a shell, a monitor, a workflow. */
export type BgTask = {
  id: string
  /** `shell`, `monitor`, `workflow`, or the engine's own word. */
  kind: string
  /** What it is, in a few words: the call's description, else its command. */
  label: string
  startedAt: number
}

/** One subagent or teammate of a session that has not finished, as `$.agent.list()` gave it. */
export type BgAgent = {
  id: string
  type: string
  label: string
  status: string
  startedAt: number
}

/** What a session keeps about itself between hooks. */
export type LocalInfo = {
  /** The first prompt the person typed, cut short: the session's name in the pane. */
  title: string
  startedAt: number
  /** When the person last sent a prompt here; 0 before the first. */
  lastPromptAt: number
  status: 'busy' | 'waiting' | 'idle'
  waitingFor?: string
  /** When a turn that ran here last ended; absent before the first. */
  finishedAt?: number
  /**
   * When a turn that answered the person last ended: one with a prompt of
   * theirs since the turn before. Absent before the first.
   */
  repliedAt?: number
  /** When the last turn here started; absent before the first. */
  turnStartedAt?: number
  /** When a turn here last stopped on the usage limit; absent before. */
  limitedAt?: number
  /** When that limit lifts, from the rate-limit window; 0 when unknown. */
  limitResetsAt?: number
}

/** One session's entry in the shared store, written by that session alone. */
export type SessionRecord = {
  id: string
  cwd: string
  title: string
  startedAt: number
  /** The session's last heartbeat. */
  lastSeen: number
  lastPromptAt: number
  /** When the session last finished a turn; 0 before the first. */
  finishedAt: number
  /**
   * When the session last finished a turn that answered the person's prompt,
   * not one a finished task's notice started; 0 before the first. An older
   * version's record, which lacks it, counts every finish.
   */
  repliedAt: number
  /** When the session last started a turn; 0 before the first. */
  turnStartedAt: number
  /** When a turn last stopped on the usage limit; 0 if none has. A later turn start clears it. */
  limitedAt: number
  /** When that limit lifts; 0 when unknown. */
  limitResetsAt: number
  status: 'busy' | 'waiting' | 'idle'
  waitingFor?: string
  /** Set by the session as it ends; the next heartbeat anywhere removes the record. */
  endedAt?: number
  tasks: BgTask[]
  agents: BgAgent[]
}

/** What the pane draws: every live session the store holds, read at `now`. */
export type Snapshot = {
  now: number
  sessions: SessionRecord[]
}

/** One usage window: the share used, 0 to 100, and when it starts over (0 when unknown). */
export type QuotaWindow = {
  used: number
  resetsAt: number
}

/** One row of the pane's quota section: the Claude account, or one of agy's model groups. */
export type QuotaLine = {
  source: 'claude' | 'agy'
  name: string
  fiveHour?: QuotaWindow
  week?: QuotaWindow
}

/** One source's reading, as the shared store keeps it. */
export type QuotaReading = {
  lines: QuotaLine[]
  /** When `lines` were read; 0 before the first reading. */
  readAt: number
  /** When any session may read it again: agy's alone. */
  retryAt?: number
  /** Why the last try failed; absent when it worked. */
  error?: string
}

/**
 * The Colab account's compute units, as `colab usage` last gave them, kept in
 * the shared store and read together with agy's quota, on its schedule. The
 * figures stay from the last reading that worked; `error` says why a later
 * one did not.
 */
export type ColabReading = {
  /** Compute units left; absent before the first reading that worked. */
  balance?: number
  /** Compute units the account spends an hour now. */
  perHour?: number
  /** Runtimes (VMs) the account holds now. */
  active?: number
  /** When the figures were read; 0 before the first reading that worked. */
  readAt: number
  /** With `isMissing`: when colab may be asked again. */
  retryAt?: number
  /** Why the last try failed; absent when it worked. */
  error?: string
  /** colab has never answered on this machine: the pane leaves the section out. */
  isMissing?: true
}

/** What the pane's quota sections draw, mirrored from the shared store. */
export type Quota = {
  claude?: QuotaReading
  agy?: QuotaReading
  colab?: ColabReading
}

/**
 * One cloud session, or one Remote Control session of another computer, as
 * the ListAgents tool lists it. It runs no copy of this mod here, so all the
 * pane knows of it is its name, where it runs and its state.
 */
export type RemoteSession = {
  /** The tool's id for it, else its short ref, else its name. */
  id: string
  name: string
  /** `cloud`: Claude Code on the web. `remote`: Remote Control, on another computer. */
  kind: 'cloud' | 'remote'
  /** The tool's word for its state: `idle`, or another. */
  status: string
  /** When a listing first showed it in this state; 0 when it was in it at the first listing. */
  since: number
  /** When a listing first showed it idle after running: a turn ended then. Absent before. */
  finishedAt?: number
}

/** Such a session as it was last listed, and when a listing first left it out. */
export type MissingSession = RemoteSession & { missingSince: number }

/** The latest listing of those sessions, as the shared store keeps it. */
export type RemoteReading = {
  sessions: RemoteSession[]
  /**
   * Those listed before that the latest listings leave out, and since when: a
   * listing can miss some for once. Not shown, and dropped after a day.
   */
  missing?: MissingSession[]
  /** When `sessions` were listed; 0 before the first listing that worked. */
  readAt: number
  /** When any session may list them again. */
  retryAt: number
  /**
   * Why the last try failed; absent when it worked.
   * `off`: Remote Control is off in the session that tried.
   * `denied`: the session refused the mod the tool.
   * `failed`: the tool failed or answered in a shape this version can't read.
   */
  error?: 'off' | 'denied' | 'failed'
}

/** The person's list of skills, as the session that last read it wrote it to the shared store. */
export type SkillList = {
  /** The address it was read from. */
  from: string
  /** The names of the skills it lists, in its order. */
  skills: string[]
  /** When it was read; 0 before the first read that worked. */
  readAt: number
  /** When any session may read it again. */
  retryAt: number
  /** The last try failed; absent when it worked. */
  error?: 'failed'
}

/** What the pane's Skill section draws: the list's skills that this session has. */
export type SkillSection = {
  /** `unread`: not yet, or no list set. `failed`: it could not be read, ever. */
  state: 'unread' | 'failed' | 'read'
  names: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'session-monitor': {
      tasks: Shaped<BgTask[]>
      local: Shaped<LocalInfo>
      snapshot: Shaped<Snapshot>
      /** The ids of the sessions the person hid from the pane. */
      hidden: string[]
      /** By session id, the finish the person marked read. */
      seen: Record<string, number>
      /** Whether this session's pane shows its page of hidden sessions. */
      showHidden: boolean
      /** The ticks left before this session's next beat, which the pane counts down. */
      countdown: number
      /** Whether Discord is told, mirrored from the shared store for the pane's button. */
      discordOn: boolean
      /** The Claude, agy and Colab quota, mirrored from the shared store for the pane's quota sections. */
      quota: Shaped<Quota>
      /** The cloud and other computers' sessions, mirrored from the shared store for the pane's section of them. */
      remote: Shaped<RemoteReading>
      /** The person's listed skills that this session has, for the pane's Skill section. */
      skillSection: Shaped<SkillSection>
    }
  }
}
