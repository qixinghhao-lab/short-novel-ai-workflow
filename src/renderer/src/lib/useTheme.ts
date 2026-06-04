import { useEffect } from 'react'
import { useLocalStorage } from './useLocalStorage'

export type ThemeChoice = 'dark' | 'light' | 'auto'
export type ResolvedTheme = 'dark' | 'light'

function systemTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'dark'
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

/**
 * Theme controller. Stores user choice (`dark` | `light` | `auto`) in
 * localStorage and writes the resolved theme to <html data-theme="…">,
 * which the stylesheet uses for CSS-variable swaps.
 */
export function useTheme(): {
  choice: ThemeChoice
  resolved: ResolvedTheme
  setChoice: (c: ThemeChoice) => void
  cycle: () => void
} {
  const [choice, setChoice] = useLocalStorage<ThemeChoice>('ui.theme', 'dark')

  const resolved: ResolvedTheme = choice === 'auto' ? systemTheme() : choice

  useEffect(() => {
    document.documentElement.dataset.theme = resolved
  }, [resolved])

  // Listen to system theme changes when in auto mode so re-resolution triggers.
  useEffect(() => {
    if (choice !== 'auto') return
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const handler = (): void => {
      document.documentElement.dataset.theme = mq.matches ? 'light' : 'dark'
    }
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [choice])

  const cycle = (): void => {
    const next: Record<ThemeChoice, ThemeChoice> = {
      dark: 'light',
      light: 'auto',
      auto: 'dark'
    }
    setChoice(next[choice])
  }

  return { choice, resolved, setChoice, cycle }
}
