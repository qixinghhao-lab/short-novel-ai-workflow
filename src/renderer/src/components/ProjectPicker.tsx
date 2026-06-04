import { useMemo, useState, type FormEvent } from 'react'
import type { Project, ProviderConfig } from '@shared/types'
import { useEffect } from 'react'
import { useLocalStorage } from '../lib/useLocalStorage'

interface Props {
  projects: Project[]
  onPick(project: Project): void
  onChange(): void | Promise<void>
}

type SortKey = 'updated' | 'created' | 'name'

export function ProjectPicker({ projects, onPick, onChange }: Props) {
  const [creating, setCreating] = useState(false)
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [query, setQuery] = useState('')
  const [sort, setSort] = useLocalStorage<SortKey>('ui.picker.sort', 'updated')

  useEffect(() => {
    window.api.providers.list().then(setProviders).catch(() => {})
  }, [])

  async function onDelete(id: number, name: string) {
    if (!confirm(`删除项目「${name}」？所有节点输出、版本、记忆都会丢失。`)) return
    await window.api.projects.remove(id)
    await onChange()
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = q
      ? projects.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.userIdea.toLowerCase().includes(q)
        )
      : projects
    const sorted = [...filtered]
    if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    else if (sort === 'created')
      sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    else sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return sorted
  }, [projects, query, sort])

  return (
    <div className="picker">
      <header className="settings-header">
        <h2>项目 <span className="hint">（{projects.length}）</span></h2>
        <button className="primary" onClick={() => setCreating(true)}>
          + 新建项目
        </button>
      </header>

      {providers.length === 0 && (
        <div className="warn-banner">
          ⚠ 还没有 Provider 配置，先去「设置」建一个，否则没法跑 AI 节点。
        </div>
      )}

      <div className="picker-toolbar">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索项目名或灵感…"
        />
        <label className="hint" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          排序
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="updated">最近更新</option>
            <option value="created">创建时间</option>
            <option value="name">名称</option>
          </select>
        </label>
      </div>

      <ul className="provider-list">
        {visible.map((p) => (
          <li key={p.id} className="provider-card project-card" onClick={() => onPick(p)}>
            <div className="provider-meta">
              <div className="provider-name">
                {p.name}
                <ActivityBadge updatedAt={p.updatedAt} />
              </div>
              <div className="provider-detail">
                目标 {p.targetWordCount} 字
                {p.userIdea && (
                  <>
                    <span className="dot">·</span>
                    <span className="snippet">
                      {p.userIdea.slice(0, 60)}
                      {p.userIdea.length > 60 ? '…' : ''}
                    </span>
                  </>
                )}
                <span className="dot">·</span>
                创建于 {p.createdAt.slice(0, 10)}
                <span className="dot">·</span>
                更新于 {p.updatedAt.slice(0, 10)}
              </div>
            </div>
            <div className="provider-actions" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => onPick(p)}>打开</button>
              <button className="danger" onClick={() => onDelete(p.id, p.name)}>
                删除
              </button>
            </div>
          </li>
        ))}
        {visible.length === 0 && projects.length > 0 && (
          <li className="empty">没有项目匹配「{query}」。</li>
        )}
        {projects.length === 0 && (
          <li className="empty">还没有项目。点右上「新建项目」开始你的第一篇短篇。</li>
        )}
      </ul>

      {creating && (
        <>
          <div className="modal-backdrop" onClick={() => setCreating(false)} />
          <CreateProjectForm
            providers={providers}
            onCancel={() => setCreating(false)}
            onCreated={async (p) => {
              setCreating(false)
              await onChange()
              onPick(p)
            }}
          />
        </>
      )}
    </div>
  )
}

interface CreateProps {
  providers: ProviderConfig[]
  onCancel(): void
  onCreated(project: Project): void
}

function CreateProjectForm({ providers, onCancel, onCreated }: CreateProps) {
  const [name, setName] = useState('')
  const [userIdea, setUserIdea] = useState('')
  const [targetWordCount, setTargetWordCount] = useState(8000)
  const [globalRules, setGlobalRules] = useState(
    '平台：中文短篇\n风格：克制、不爽文、人物声音明显、对话占比 ≥50%'
  )
  const [providerId, setProviderId] = useState<number | null>(providers[0]?.id ?? null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const p = await window.api.projects.create({
        name: name.trim(),
        userIdea: userIdea.trim(),
        targetWordCount,
        globalRules,
        defaultProviderId: providerId
      })
      onCreated(p)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="provider-form modal modal-wide" onSubmit={submit}>
      <h3>新建项目</h3>
      {error && <div className="error">{error}</div>}

      <label>
        项目名
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoFocus />
      </label>

      <label>
        模糊灵感（一两句话即可，节点 1 会展开它）
        <textarea
          rows={3}
          value={userIdea}
          onChange={(e) => setUserIdea(e.target.value)}
          placeholder="例：一个常年代写情书的中年男人，某天发现客户其实是写给自己已故妻子。"
        />
      </label>

      <label>
        目标字数
        <input
          type="number"
          min={500}
          max={200000}
          step={500}
          value={targetWordCount}
          onChange={(e) => setTargetWordCount(Number(e.target.value))}
        />
      </label>

      <label>
        全局规则 / 平台参数
        <textarea
          rows={4}
          value={globalRules}
          onChange={(e) => setGlobalRules(e.target.value)}
        />
      </label>

      <label>
        默认 Provider（可在每个节点单独覆盖）
        <select
          value={providerId ?? ''}
          onChange={(e) => setProviderId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">— 不设默认 —</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.model})
            </option>
          ))}
        </select>
      </label>

      <div className="form-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button type="submit" className="primary" disabled={busy || !name.trim()}>
          {busy ? '创建中…' : '创建'}
        </button>
      </div>
    </form>
  )
}

function ActivityBadge({ updatedAt }: { updatedAt: string }) {
  const t = Date.parse(updatedAt)
  if (Number.isNaN(t)) return null
  const ageMs = Date.now() - t
  const dayMs = 24 * 60 * 60 * 1000
  if (ageMs < dayMs) return <span className="activity-badge fresh">今天</span>
  if (ageMs < 3 * dayMs) {
    const d = Math.floor(ageMs / dayMs)
    return <span className="activity-badge recent">{d} 天前</span>
  }
  if (ageMs < 30 * dayMs) {
    const d = Math.floor(ageMs / dayMs)
    return <span className="activity-badge">{d} 天前</span>
  }
  return <span className="activity-badge stale">超 30 天</span>
}
