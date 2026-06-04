import { useState } from 'react'

/**
 * Compact stats + copy strip that sits above a long-form text output
 * (chapter manuscript, AI output, etc.). Chinese-character count and
 * total-character count are both meaningful for novel work, so both shown.
 */
export function OutputToolbar({
  text,
  extra
}: {
  text: string
  extra?: React.ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const charCount = text.length
  const lineCount = text ? text.split('\n').length : 0

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard blocked — silently ignore */
    }
  }

  return (
    <div className="output-toolbar">
      <span className="stat">
        中文 <strong>{cjkCount}</strong>
      </span>
      <span className="stat">
        字符 <strong>{charCount}</strong>
      </span>
      <span className="stat">
        行 <strong>{lineCount}</strong>
      </span>
      <button onClick={copy} disabled={!text} title="复制全文">
        {copied ? '✓ 已复制' : '复制'}
      </button>
      {extra}
    </div>
  )
}
