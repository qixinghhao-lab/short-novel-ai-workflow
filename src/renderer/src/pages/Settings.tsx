import { useEffect, useState } from 'react'
import type {
  ProviderConfig,
  ProviderConfigInput,
  TestConnectionResult
} from '@shared/types'
import { ProviderForm } from '../components/ProviderForm'

export function Settings() {
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [editing, setEditing] = useState<ProviderConfig | 'new' | null>(null)
  const [testing, setTesting] = useState<Record<number, boolean>>({})
  const [results, setResults] = useState<Record<number, TestConnectionResult>>({})
  const [error, setError] = useState<string | null>(null)

  async function refresh() {
    try {
      setProviders(await window.api.providers.list())
    } catch (e) {
      setError((e as Error).message)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function onSave(input: ProviderConfigInput, id?: number) {
    setError(null)
    try {
      if (id == null) await window.api.providers.create(input)
      else await window.api.providers.update(id, input)
      setEditing(null)
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function onDelete(id: number) {
    if (!confirm('删除这个 Provider 配置？')) return
    await window.api.providers.remove(id)
    await refresh()
  }

  async function onTest(id: number) {
    setTesting((p) => ({ ...p, [id]: true }))
    try {
      const r = await window.api.providers.test(id)
      setResults((p) => ({ ...p, [id]: r }))
    } catch (e) {
      setResults((p) => ({
        ...p,
        [id]: { ok: false, durationMs: 0, error: (e as Error).message, via: 'chat' }
      }))
    } finally {
      setTesting((p) => ({ ...p, [id]: false }))
    }
  }

  return (
    <div className="settings">
      <header className="settings-header">
        <h2>API Provider 配置</h2>
        <button onClick={() => setEditing('new')}>+ 新建</button>
      </header>

      {error && <div className="error">{error}</div>}

      <ul className="provider-list">
        {providers.map((p) => (
          <li key={p.id} className="provider-card">
            <div className="provider-meta">
              <div className="provider-name">
                {p.name}
                <span className="badge">{p.kind}</span>
              </div>
              <div className="provider-detail">
                <code>{p.baseUrl}</code>
                <span className="dot">·</span>
                <code>{p.model}</code>
                <span className="dot">·</span>
                {p.hasKey ? (
                  <span className="ok-text">已配置 Key</span>
                ) : (
                  <span className="warn-text">⚠ 未配置 Key</span>
                )}
              </div>
              {results[p.id] && <TestResultLine r={results[p.id]!} />}
            </div>
            <div className="provider-actions">
              <button
                onClick={() => onTest(p.id)}
                disabled={testing[p.id] || !p.hasKey}
              >
                {testing[p.id] ? '测试中…' : '测试连接'}
              </button>
              <button onClick={() => setEditing(p)}>编辑</button>
              <button className="danger" onClick={() => onDelete(p.id)}>
                删除
              </button>
            </div>
          </li>
        ))}
        {providers.length === 0 && (
          <li className="empty">还没有 Provider 配置。点右上「新建」开始。</li>
        )}
      </ul>

      {editing && (
        <>
          <div className="modal-backdrop" onClick={() => setEditing(null)} />
          <ProviderForm
            initial={editing === 'new' ? null : editing}
            onCancel={() => setEditing(null)}
            onSave={(input) =>
              onSave(input, editing === 'new' ? undefined : editing.id)
            }
          />
        </>
      )}
    </div>
  )
}

function TestResultLine({ r }: { r: TestConnectionResult }) {
  if (r.ok) {
    return (
      <div className="test-result ok">
        ✓ {r.via === 'models' ? '通过 /models' : '通过 chat'}
        {r.httpStatus ? ` · HTTP ${r.httpStatus}` : ''} · {r.durationMs}ms
        {r.modelEcho && r.modelEcho !== '' ? ` · model: ${r.modelEcho}` : ''}
        {r.responsePreview && <div className="preview">{r.responsePreview}</div>}
      </div>
    )
  }
  return (
    <div className="test-result fail">
      ✗ 失败 · {r.durationMs}ms
      {r.error && <div className="preview">{r.error}</div>}
    </div>
  )
}
