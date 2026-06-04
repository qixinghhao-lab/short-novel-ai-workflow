// Minimal OpenAI-compatible chat client.
// Both DeepSeek and "openai-compatible" providers use the same /chat/completions shape.
// Convention: baseUrl includes any /v1 prefix; we append the path verbatim.

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  baseUrl: string
  apiKey: string
  model: string
  messages: ChatMessage[]
  temperature?: number
  maxTokens?: number
  topP?: number
  signal?: AbortSignal
}

export interface ChatResponse {
  content: string
  httpStatus: number
  raw: unknown
  promptTokens?: number
  completionTokens?: number
}

export interface StreamChatRequest extends ChatRequest {
  /** Called with each delta-text chunk as it arrives (already utf-8 decoded). */
  onChunk(text: string): void
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path
}

// Errors that are safe to retry: network errors, 5xx, 429.
function isRetryable(err: unknown): boolean {
  if (!err) return false
  if (err instanceof Error) {
    if (err.name === 'AbortError') return false
    const m = err.message.match(/^HTTP (\d+):/)
    if (m) {
      const code = Number(m[1])
      return code === 429 || (code >= 500 && code < 600)
    }
    // Generic network failures (fetch failed, ENOTFOUND, ETIMEDOUT, etc.).
    return /fetch failed|network|ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up/i.test(
      err.message
    )
  }
  return false
}

/**
 * Wrap an async operation with exponential backoff (1s, 2s, 4s).
 * Stops immediately on AbortError or non-retryable errors.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { maxAttempts?: number; baseDelayMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3
  const baseDelay = opts.baseDelayMs ?? 1000
  let lastErr: unknown
  for (let i = 0; i < maxAttempts; i++) {
    if (opts.signal?.aborted) throw new Error('aborted')
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      if (!isRetryable(err) || i === maxAttempts - 1) throw err
      const delay = baseDelay * Math.pow(2, i)
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delay)
        opts.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t)
            reject(new Error('aborted'))
          },
          { once: true }
        )
      })
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('retry exhausted')
}

export async function chatCompletion(req: ChatRequest): Promise<ChatResponse> {
  return withRetry(() => chatCompletionOnce(req), { signal: req.signal })
}

async function chatCompletionOnce(req: ChatRequest): Promise<ChatResponse> {
  const url = joinUrl(req.baseUrl, '/chat/completions')
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${req.apiKey}`
    },
    body: JSON.stringify({
      model: req.model,
      messages: req.messages,
      temperature: req.temperature ?? 0.7,
      max_tokens: req.maxTokens,
      top_p: req.topP,
      stream: false
    }),
    signal: req.signal
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`)
  }
  let parsed: {
    choices?: Array<{ message?: { content?: string } }>
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  }
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`Non-JSON response: ${text.slice(0, 500)}`)
  }
  const content = parsed?.choices?.[0]?.message?.content ?? ''
  return {
    content,
    httpStatus: res.status,
    raw: parsed,
    promptTokens: parsed?.usage?.prompt_tokens,
    completionTokens: parsed?.usage?.completion_tokens
  }
}

export async function chatCompletionStream(req: StreamChatRequest): Promise<ChatResponse> {
  return withRetry(() => chatCompletionStreamOnce(req), { signal: req.signal })
}

async function chatCompletionStreamOnce(req: StreamChatRequest): Promise<ChatResponse> {
  const url = joinUrl(req.baseUrl, '/chat/completions')
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${req.apiKey}`,
      Accept: 'text/event-stream'
    },
    body: JSON.stringify({
      model: req.model,
      messages: req.messages,
      temperature: req.temperature ?? 0.7,
      max_tokens: req.maxTokens,
      top_p: req.topP,
      stream: true
    }),
    signal: req.signal
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`)
  }
  if (!res.body) throw new Error('streaming response missing body')

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let aggregate = ''
  let promptTokens: number | undefined
  let completionTokens: number | undefined
  let lastRaw: unknown = null

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    // SSE messages are separated by blank lines.
    let sep: number
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)

      // Each block can have multiple `data:` lines; we concatenate them.
      const dataLines: string[] = []
      for (const line of block.split('\n')) {
        const t = line.trimStart()
        if (t.startsWith('data:')) dataLines.push(t.slice(5).trim())
      }
      if (dataLines.length === 0) continue
      const payload = dataLines.join('\n')
      if (payload === '[DONE]') {
        // Some providers send [DONE] before finishing the stream.
        continue
      }
      let parsed: {
        choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      try {
        parsed = JSON.parse(payload)
      } catch {
        continue
      }
      lastRaw = parsed
      const piece =
        parsed?.choices?.[0]?.delta?.content ?? parsed?.choices?.[0]?.message?.content ?? ''
      if (piece) {
        aggregate += piece
        try {
          req.onChunk(piece)
        } catch {
          // never let consumer errors break the stream
        }
      }
      if (parsed?.usage) {
        promptTokens = parsed.usage.prompt_tokens
        completionTokens = parsed.usage.completion_tokens
      }
    }
  }

  // Drain any trailing partial frame that didn't end with \n\n.
  if (buffer.trim().length > 0) {
    for (const line of buffer.split('\n')) {
      const t = line.trimStart()
      if (!t.startsWith('data:')) continue
      const payload = t.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>
        }
        const piece = parsed?.choices?.[0]?.delta?.content ?? ''
        if (piece) {
          aggregate += piece
          try {
            req.onChunk(piece)
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  return {
    content: aggregate,
    httpStatus: res.status,
    raw: lastRaw,
    promptTokens,
    completionTokens
  }
}

export async function listModels(
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<{ httpStatus: number; ids: string[] }> {
  const url = joinUrl(baseUrl, '/models')
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal
  })
  if (!res.ok) return { httpStatus: res.status, ids: [] }
  const json = (await res.json()) as { data?: Array<{ id?: unknown }> }
  const ids: string[] = (json?.data ?? [])
    .map((m) => m?.id)
    .filter((x): x is string => typeof x === 'string')
  return { httpStatus: res.status, ids }
}
