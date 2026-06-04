import { useCallback, useEffect, useState } from 'react'

/**
 * Typed localStorage hook. Reads once on mount, writes on every change.
 * Multiple components sharing the same key stay in sync within the same tab via
 * the `storage` event won't fire — we use a tiny module-level event bus instead.
 */
const subscribers = new Map<string, Set<(v: unknown) => void>>()

function notify(key: string, value: unknown): void {
  const subs = subscribers.get(key)
  if (!subs) return
  for (const fn of subs) fn(value)
}

function subscribe(key: string, fn: (v: unknown) => void): () => void {
  let subs = subscribers.get(key)
  if (!subs) {
    subs = new Set()
    subscribers.set(key, subs)
  }
  subs.add(fn)
  return () => {
    subs!.delete(fn)
  }
}

export function useLocalStorage<T>(
  key: string,
  initial: T
): [T, (v: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      if (raw == null) return initial
      return JSON.parse(raw) as T
    } catch {
      return initial
    }
  })

  // Cross-component sync within the same tab.
  useEffect(() => {
    return subscribe(key, (v) => setValue(v as T))
  }, [key])

  const setAndStore = useCallback(
    (next: T | ((prev: T) => T)): void => {
      setValue((prev) => {
        const resolved =
          typeof next === 'function' ? (next as (p: T) => T)(prev) : next
        try {
          localStorage.setItem(key, JSON.stringify(resolved))
        } catch {
          /* quota / private mode — ignore */
        }
        notify(key, resolved)
        return resolved
      })
    },
    [key]
  )

  return [value, setAndStore]
}
