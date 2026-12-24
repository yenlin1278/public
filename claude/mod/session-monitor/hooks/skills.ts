import type { EngineInterface as Engine } from 'claude-code'

import type { SkillList, SkillSection } from '../types'
import { SKILLS_CLAIM_MS, SKILLS_EVERY_MS, SKILLS_KEY, SKILLS_RETRY_MS, readSkills, writeSkills } from './state'
import { clip, field, num, str } from './util'

// The pane's Skill section: the skills the person's own list names that this
// session has. The list is a Markdown file on the web, with the skill's name
// in the first column of its tables. One session reads it for all, as agy's
// quota is read; which of them are installed each session asks its own engine,
// as a project can bring skills of its own.

/** Where a skill comes from when it ships with Claude: not one the person installed. */
const SHIPPED = new Set(['built-in', 'syncedSkills'])
/** How often a session asks its engine which skills it has. */
const INSTALLED_EVERY_MS = 60_000
/** The most skills taken from a list. */
const MAX_LISTED = 200

/** The list's address, from the mod's option; '' for no Skill section. */
let address = ''
/** The names this session's installed skills go by, once its engine has said. */
let installed: ReadonlySet<string> | undefined
let installedAt = 0
/** Whether this process is asking its engine now. */
let isAsking = false
/** Whether this process is reading the list now. */
let inFlight = false

/** Takes the list's address; a page on GitHub is read as the file it shows. */
export function setSkillList(option: string): void {
  const page = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(option.trim())
  const url = page ? `https://raw.githubusercontent.com/${page[1]}/${page[2]}/${page[3]}` : option.trim()
  address = /^https:\/\//.test(url) ? url : ''
  installed = undefined
  installedAt = 0
}

/** The skills a list names, in its order, each once. */
export function listedSkills(markdown: string): string[] {
  const out = new Set<string>()
  let isBody = false
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) {
      isBody = false
    } else if (/^[\s|:-]+$/.test(line)) {
      // The rule below a table's head: the skills follow.
      isBody = true
    } else if (isBody) {
      const cell = line.trim().split('|')[1] ?? ''
      // `[name](address)` and code marks, down to the name.
      const name = clip(cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, ''), 80)
      if (name) out.add(name)
    }
  }
  return [...out].slice(0, MAX_LISTED)
}

/** A name as both sides may write it: `ui-ux-pro-max-skill` and `ui-ux-pro-max` are one. */
function plain(name: string): string {
  return name.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/-skills?$/, '')
}

/**
 * The names the skills the person installed go by: their own, and that of the
 * plugin they came with, as a list may name the collection. `undefined` when
 * the engine doesn't say.
 */
async function installedNames($: Engine): Promise<ReadonlySet<string> | undefined> {
  const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => undefined)
  const breakdown = usage?.context.breakdown
  if (!breakdown) return undefined
  return new Set(
    (breakdown.skills?.skillFrontmatter ?? [])
      .filter(s => !SHIPPED.has(s.source))
      .flatMap(s => [...s.name.split(':'), s.pluginName ?? ''])
      .map(plain)
      .filter(Boolean),
  )
}

/** What the section shows of `list`: the skills installed here. */
function sectionOf(list: SkillList, names: ReadonlySet<string>): SkillSection {
  if (list.readAt === 0) return { state: list.error ? 'failed' : 'unread', names: [] }
  return { state: 'read', names: list.skills.filter(name => names.has(plain(name))) }
}

/**
 * Follows the list in the shared store at each beat, and reads it anew once it
 * is due. The beat waits on neither the read nor the engine's answer: each
 * brings the section up to date itself as it comes.
 */
export async function syncSkills($: Engine, now: number): Promise<void> {
  if (!address) {
    await mirror($, { state: 'unread', names: [] })
    return
  }
  if (!isAsking && now - installedAt >= INSTALLED_EVERY_MS) void askInstalled($, now)
  const held = await $.store.get(SKILLS_KEY, { isVersioned: true })
  const list = skillListOf(held.value)
  if (!inFlight && now >= (list?.retryAt ?? 0)) void readList($, now, list, held.version)
  if (list && installed) await mirror($, sectionOf(list, installed))
}

/** Asks the engine which skills this session has; no answer leaves the last one standing. */
async function askInstalled($: Engine, now: number): Promise<void> {
  isAsking = true
  try {
    installedAt = now
    const names = await installedNames($)
    if (!names) return
    installed = names
    const list = skillListOf(await $.store.get(SKILLS_KEY))
    if (list) await mirror($, sectionOf(list, names))
  } catch {
    // Asked again in a minute.
  } finally {
    isAsking = false
  }
}

/** Puts the section where the pane reads it; unchanged, no redraw. */
async function mirror($: Engine, next: SkillSection): Promise<void> {
  if (JSON.stringify(next) !== JSON.stringify(await readSkills($))) await writeSkills($, next)
}

/**
 * Reads the list, once, if this session claims it: the claim moves the next
 * try out, so the others wait on this one. A read that fails keeps the skills
 * last read, and is tried again sooner.
 */
async function readList(
  $: Engine,
  now: number,
  prev: SkillList | undefined,
  version: number,
): Promise<void> {
  inFlight = true
  try {
    const base: SkillList = prev ?? { from: address, skills: [], readAt: 0, retryAt: 0 }
    const claim: SkillList = { ...base, retryAt: now + SKILLS_CLAIM_MS }
    const { isSet } = await $.store.set(SKILLS_KEY, claim, { ifVersion: version })
    if (!isSet) return
    const got = await $.http.fetch(address, { timeoutMs: 10_000 }).catch(() => undefined)
    const done = await $.clock.now()
    const next: SkillList = got?.ok
      ? { from: address, skills: listedSkills(got.text), readAt: done, retryAt: done + SKILLS_EVERY_MS }
      : { ...base, retryAt: done + SKILLS_RETRY_MS, error: 'failed' }
    await $.store.set(SKILLS_KEY, next)
    if (installed) await mirror($, sectionOf(next, installed))
  } catch {
    // The claim stands; another session, or this one, tries again once it lapses.
  } finally {
    inFlight = false
  }
}

/** The list another session wrote, or `undefined`: none, or one from another address. */
function skillListOf(value: unknown): SkillList | undefined {
  const skills = field(value, 'skills')
  if (!Array.isArray(skills) || str(field(value, 'from')) !== address) return undefined
  return {
    from: address,
    skills: skills.map(str).filter(Boolean),
    readAt: num(field(value, 'readAt')),
    retryAt: num(field(value, 'retryAt')),
    ...(field(value, 'error') === 'failed' ? { error: 'failed' as const } : {}),
  }
}
