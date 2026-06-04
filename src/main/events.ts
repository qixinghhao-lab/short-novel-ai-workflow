// Lightweight event broadcasting from main → all renderer windows.
// Used for streaming AI output and chapter-loop progress.
import { BrowserWindow } from 'electron'

export function emit(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) {
      try {
        w.webContents.send(channel, payload)
      } catch {
        /* swallow — renderer may be torn down mid-emit */
      }
    }
  }
}

/**
 * Batches stream tokens to reduce IPC pressure.
 * SSE token streams can fire hundreds of events per chapter; coalescing
 * them into ~32ms windows (or 256-char threshold) keeps the renderer responsive
 * without losing the live-typing effect.
 *
 * Always call `flush()` after the stream finishes to drain any tail buffer.
 */
export function makeChunkCoalescer(
  flush: (text: string) => void,
  maxChars = 256,
  maxMs = 32
): { push: (text: string) => void; flush: () => void } {
  let buf = ''
  let timer: NodeJS.Timeout | null = null
  const drain = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (buf.length === 0) return
    const t = buf
    buf = ''
    try {
      flush(t)
    } catch {
      /* never let consumer errors break the stream */
    }
  }
  return {
    push(text: string): void {
      if (!text) return
      buf += text
      if (buf.length >= maxChars) drain()
      else if (!timer) timer = setTimeout(drain, maxMs)
    },
    flush: drain
  }
}

// Channels (kept here so main + preload + renderer can't drift):
export const CH_NODE_STREAM = 'events:nodeStream'
export const CH_CHAPTER_PROGRESS = 'events:chapterProgress'

export interface NodeStreamEvent {
  projectId: number
  nodeId: string
  runId: number
  phase: 'start' | 'chunk' | 'done' | 'error'
  chunk?: string // present when phase === 'chunk'
  error?: string // present when phase === 'error'
  artifactId?: number // present when phase === 'done'
}

export interface ChapterProgressEvent {
  projectId: number
  chapterIndex: number
  attempt: number
  phase:
    | 'write_start'
    | 'write_chunk'
    | 'write_done'
    | 'review_start'
    | 'review_chunk'
    | 'review_done'
    | 'passed'
    | 'failed'
    | 'rewrite_planned'
    | 'aborted'
  chunk?: string
  message?: string
  passed?: boolean
}
