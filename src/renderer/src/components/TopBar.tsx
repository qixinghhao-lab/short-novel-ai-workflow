import type { ThemeChoice } from '../lib/useTheme'

type Tab = 'workspace' | 'settings'

/**
 * Single top navigation bar across all pages. Holds:
 *  - app brand
 *  - tab switcher (workspace / settings)
 *  - theme toggle (dark / light / auto)
 *  - keyboard-shortcuts help opener
 *
 * Project-related controls (switcher, edit, back) live in the workspace
 * sub-header inside `NodeWorkspaceView`, so this bar stays the same regardless
 * of which project is open.
 */
export function TopBar({
  tab,
  onTab,
  themeChoice,
  onCycleTheme,
  onOpenHelp
}: {
  tab: Tab
  onTab(t: Tab): void
  themeChoice: ThemeChoice
  onCycleTheme(): void
  onOpenHelp(): void
}) {
  const themeIcon =
    themeChoice === 'dark' ? '🌙' : themeChoice === 'light' ? '☀️' : '🖥'
  const themeLabel =
    themeChoice === 'dark' ? '深色' : themeChoice === 'light' ? '浅色' : '跟随系统'

  return (
    <nav className="topbar">
      <div className="brand">知乎短篇小说工作流</div>
      <div className="tabs">
        <button
          className={tab === 'workspace' ? 'tab active' : 'tab'}
          onClick={() => onTab('workspace')}
          title="Ctrl/⌘+1"
        >
          工作区
        </button>
        <button
          className={tab === 'settings' ? 'tab active' : 'tab'}
          onClick={() => onTab('settings')}
          title="Ctrl/⌘+2"
        >
          设置
        </button>
      </div>
      <div className="topbar-spacer" />
      <button
        className="icon-btn"
        onClick={onCycleTheme}
        title={`主题：${themeLabel}（点击切换）`}
      >
        {themeIcon}
      </button>
      <button
        className="icon-btn"
        onClick={onOpenHelp}
        title="键盘快捷键（?）"
      >
        ?
      </button>
    </nav>
  )
}
