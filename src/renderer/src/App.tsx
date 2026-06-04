import { useEffect, useState } from 'react'
import { Workspace } from './pages/Workspace'
import { Settings } from './pages/Settings'
import { TopBar } from './components/TopBar'
import { ShortcutsHelp } from './components/ShortcutsHelp'
import { useTheme } from './lib/useTheme'
import { useLocalStorage } from './lib/useLocalStorage'

type Tab = 'workspace' | 'settings'

export function App() {
  // Remember last tab across launches. Default to workspace on first run —
  // most users come back to work, not to fiddle with settings.
  const [tab, setTab] = useLocalStorage<Tab>('ui.tab', 'workspace')
  const [helpOpen, setHelpOpen] = useState(false)
  const { choice, cycle } = useTheme()

  // Global shortcuts: `?` toggles help, Ctrl/⌘+1/2 switch tabs.
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      const inField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (e.key === '?' && !inField) {
        e.preventDefault()
        setHelpOpen((v) => !v)
        return
      }
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && (e.key === '1' || e.key === '2')) {
        e.preventDefault()
        setTab(e.key === '1' ? 'workspace' : 'settings')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [setTab])

  return (
    <div className="app">
      <TopBar
        tab={tab}
        onTab={setTab}
        themeChoice={choice}
        onCycleTheme={cycle}
        onOpenHelp={() => setHelpOpen(true)}
      />
      <main className="content">
        {tab === 'workspace' ? <Workspace /> : <Settings />}
      </main>
      {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}
    </div>
  )
}
