import { chatCompletion, listModels } from './client'
import type { TestConnectionResult } from '@shared/types'

const TIMEOUT_MS = 15000

export async function testConnection(opts: {
  baseUrl: string
  apiKey: string
  model: string
}): Promise<TestConnectionResult> {
  const start = Date.now()
  const ac = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ac.abort()
  }, TIMEOUT_MS)

  try {
    // 1) Try /models first.
    try {
      const m = await listModels(opts.baseUrl, opts.apiKey, ac.signal)
      if (m.httpStatus === 200 && m.ids.length > 0) {
        const matched = m.ids.includes(opts.model)
        return {
          ok: true,
          durationMs: Date.now() - start,
          httpStatus: m.httpStatus,
          modelEcho: matched ? opts.model : m.ids[0],
          responsePreview:
            `models endpoint OK · ${m.ids.length} models found · target ` +
            (matched ? 'present' : 'NOT in list (provider may still accept it)'),
          via: 'models'
        }
      }
    } catch {
      // fall through to chat completion
    }

    // 2) Fallback: minimal chat completion.
    const c = await chatCompletion({
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
      model: opts.model,
      messages: [{ role: 'user', content: 'Reply with the single word: pong' }],
      maxTokens: 8,
      temperature: 0,
      signal: ac.signal
    })
    return {
      ok: true,
      durationMs: Date.now() - start,
      httpStatus: c.httpStatus,
      modelEcho: opts.model,
      responsePreview: c.content.slice(0, 200),
      via: 'chat'
    }
  } catch (err) {
    const raw = (err as Error).message
    const error = timedOut
      ? `测试超时（${TIMEOUT_MS / 1000}s）：网络阻塞或 provider 无响应`
      : redact(raw, opts.apiKey)
    return {
      ok: false,
      durationMs: Date.now() - start,
      error,
      via: 'chat'
    }
  } finally {
    clearTimeout(timer)
  }
}

function redact(msg: string, apiKey: string): string {
  if (!apiKey) return msg
  return msg.split(apiKey).join('***')
}
