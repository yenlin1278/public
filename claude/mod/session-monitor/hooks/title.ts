import type { EngineInterface } from 'claude-code'

import { clip, field, str } from './util'

// The session's name as the desktop app's sidebar shows it. The app keeps it
// in the session's transcript as a `custom-title` entry and writes that entry
// again from time to time, so the newest one sits near the file's end.

type Engine = EngineInterface

/** How much of the transcript's end each heartbeat reads. */
const TAIL = 64 * 1024
/** How far back the first look goes when the end holds no title. */
const DEEP = 4 * 1024 * 1024

let file = ''
let size = -1
let title = ''
let lookedDeep = false

/**
 * The session's title, `''` while it has none. A transcript that has not
 * grown is not read again, and a read that fails keeps the title last found.
 */
export async function sessionTitle(
  $: Engine,
  sessionId: string,
  transcriptPath: string,
): Promise<string> {
  if (!transcriptPath) return ''
  if (transcriptPath !== file) {
    file = transcriptPath
    size = -1
    title = ''
    lookedDeep = false
  }
  try {
    const now = (await $.fs.stat(file)).size
    if (now === size) return title
    size = now
    const from = Math.max(0, now - TAIL)
    let found = lastTitle(await $.fs.read(file, { offset: from, length: now - from }), sessionId)
    if (found === undefined && !title && !lookedDeep && from > 0) {
      lookedDeep = true
      const start = Math.max(0, now - DEEP)
      // Overlaps the tail a little, so an entry across the seam is read whole.
      const length = Math.min(from - start + 4096, now - start)
      found = lastTitle(await $.fs.read(file, { offset: start, length }), sessionId)
    }
    if (found !== undefined) title = found
  } catch {
    // No transcript here, or the read was refused: keep what was found.
  }
  return title
}

/** The newest `custom-title` entry of this session in a stretch of the transcript. */
function lastTitle(text: string, sessionId: string): string | undefined {
  let found: string | undefined
  for (const line of text.split('\n')) {
    if (!line.includes('"custom-title"')) continue
    try {
      const entry: unknown = JSON.parse(line)
      if (field(entry, 'type') !== 'custom-title') continue
      const owner = str(field(entry, 'sessionId'))
      const name = clip(str(field(entry, 'customTitle')), 80)
      if (name && (!owner || owner === sessionId)) found = name
    } catch {
      // A line cut at the stretch's edge.
    }
  }
  return found
}
