import { describe, expect, it, vi } from 'vitest'
import { withRetry } from '../src/main/ai/client'

describe('withRetry', () => {
  it('returns immediately on success', async () => {
    const fn = vi.fn(async () => 'ok')
    const r = await withRetry(fn)
    expect(r).toBe('ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('retries on retryable HTTP errors and eventually succeeds', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      if (calls < 3) throw new Error('HTTP 503: gateway')
      return 'finally'
    })
    const r = await withRetry(fn, { baseDelayMs: 1 })
    expect(r).toBe('finally')
    expect(calls).toBe(3)
  })

  it('does not retry on non-retryable HTTP errors', async () => {
    const fn = vi.fn(async () => {
      throw new Error('HTTP 400: bad request')
    })
    await expect(withRetry(fn, { baseDelayMs: 1 })).rejects.toThrow('HTTP 400')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('retries on 429 rate limits', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      if (calls === 1) throw new Error('HTTP 429: rate limit')
      return 'ok'
    })
    const r = await withRetry(fn, { baseDelayMs: 1 })
    expect(r).toBe('ok')
    expect(calls).toBe(2)
  })

  it('retries on network-style errors', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      if (calls === 1) throw new Error('fetch failed')
      return 'ok'
    })
    const r = await withRetry(fn, { baseDelayMs: 1 })
    expect(r).toBe('ok')
    expect(calls).toBe(2)
  })

  it('gives up after maxAttempts', async () => {
    const fn = vi.fn(async () => {
      throw new Error('HTTP 502: bad gateway')
    })
    await expect(
      withRetry(fn, { baseDelayMs: 1, maxAttempts: 2 })
    ).rejects.toThrow('HTTP 502')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('aborts when signal already aborted', async () => {
    const ctrl = new AbortController()
    ctrl.abort()
    const fn = vi.fn(async () => 'should not run')
    await expect(withRetry(fn, { signal: ctrl.signal })).rejects.toThrow(/abort/i)
    expect(fn).not.toHaveBeenCalled()
  })
})
