// Tracks AbortControllers for in-flight runs so the renderer can cancel them.
const registry = new Map<string, AbortController>()

export function makeKey(kind: 'node' | 'chapter', projectId: number, id: string | number): string {
  return `${kind}:${projectId}:${id}`
}

export function register(key: string): AbortController {
  cancel(key) // free any prior controller under same key
  const ctrl = new AbortController()
  registry.set(key, ctrl)
  return ctrl
}

export function release(key: string, ctrl?: AbortController): void {
  const cur = registry.get(key)
  if (!ctrl || cur === ctrl) registry.delete(key)
}

export function cancel(key: string): boolean {
  const ctrl = registry.get(key)
  if (!ctrl) return false
  try {
    ctrl.abort()
  } catch {
    /* ignore */
  }
  registry.delete(key)
  return true
}

export function cancelAll(): void {
  for (const [, c] of registry) {
    try {
      c.abort()
    } catch {
      /* ignore */
    }
  }
  registry.clear()
}
