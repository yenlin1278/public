/** What a waiting session waits on, as the engine names it. */
export const WAITING_FOR: Readonly<Record<string, string>> = {
  'permission prompt': '等你核准權限',
  'input needed': '等你輸入',
  'dialog open': '等你回對話框',
  'goal proposal': '等你看目標',
  'sandbox request': '等你核准沙箱',
  'worker request': '等你回子程序',
}

/** `o[k]` of a value whose shape is not known. */
export function field(o: unknown, k: string): unknown {
  return o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined
}

export function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

export function num(v: unknown): number {
  return typeof v === 'number' && isFinite(v) ? v : 0
}

/** One line of at most `max` characters, an ellipsis where it was cut. */
export function clip(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim())
  return chars.length > max ? chars.slice(0, Math.max(1, max - 1)).join('') + '…' : chars.join('')
}

/**
 * The watch the app keeps on a published artifact for its comments: armed on
 * publishing and again on each resume, it lasts as long as the session. Nobody
 * waits on it, so it is neither listed nor counted as work.
 */
export function isArtifactWatch(kind: string, label: string): boolean {
  return kind === 'monitor' && /^live updates for artifact\b/i.test(label.trim())
}

/** A duration, short: `42s`, `5m`, `3h12m`, `2d`. */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`
  return `${Math.floor(s / 86_400)}d`
}

/** A moment as local month, day and time: `12/07 17:09`. */
export function clockTime(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** The last part of a path, with either kind of slash. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}
