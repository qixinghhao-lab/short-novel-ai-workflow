import { useEffect } from 'react'

/**
 * `?` overlay listing global + per-pane shortcuts. Closed by Escape or
 * clicking the backdrop. Content is hard-coded — keep in sync with actual
 * handlers in NodePane / NodeWorkspaceView / App.
 */
export function ShortcutsHelp({ onClose }: { onClose(): void }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  return (
    <div className="shortcuts-overlay" onClick={onClose}>
      <div className="shortcuts-card" onClick={(e) => e.stopPropagation()}>
        <h3>键盘快捷键</h3>
        <table>
          <tbody>
            <tr>
              <td className="k"><kbd>?</kbd></td>
              <td className="desc">显示 / 隐藏本帮助</td>
            </tr>
            <tr>
              <td className="k"><kbd>Ctrl/⌘</kbd> + <kbd>1</kbd></td>
              <td className="desc">切换到工作区</td>
            </tr>
            <tr>
              <td className="k"><kbd>Ctrl/⌘</kbd> + <kbd>2</kbd></td>
              <td className="desc">切换到设置</td>
            </tr>
            <tr>
              <td className="k"><kbd>Ctrl/⌘</kbd> + <kbd>Enter</kbd></td>
              <td className="desc">运行当前节点 / 提交修改重写</td>
            </tr>
            <tr>
              <td className="k"><kbd>Ctrl/⌘</kbd> + <kbd>S</kbd></td>
              <td className="desc">保存编辑中的 Prompt</td>
            </tr>
            <tr>
              <td className="k"><kbd>Esc</kbd></td>
              <td className="desc">关闭弹窗 / 帮助</td>
            </tr>
            <tr>
              <td className="k">双击分隔条</td>
              <td className="desc">重置面板宽度到默认</td>
            </tr>
          </tbody>
        </table>
        <div className="shortcuts-foot">
          <button className="primary" onClick={onClose}>知道了</button>
        </div>
      </div>
    </div>
  )
}
