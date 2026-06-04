import { useState, type FormEvent } from 'react'
import type { Project, ProviderConfig } from '@shared/types'

/**
 * Edit basic project metadata (name, idea, target word count, global rules,
 * default provider). Lives inside the workspace so users don't need to go
 * back to the picker just to fix a typo or adjust the target.
 *
 * Project memory stays in the right pane — too long-form for this dialog.
 */
export function EditProjectModal({
  project,
  providers,
  onCancel,
  onSaved
}: {
  project: Project
  providers: ProviderConfig[]
  onCancel(): void
  onSaved(updated: Project): void
}) {
  const [name, setName] = useState(project.name)
  const [userIdea, setUserIdea] = useState(project.userIdea)
  const [targetWordCount, setTargetWordCount] = useState(project.targetWordCount)
  const [globalRules, setGlobalRules] = useState(project.globalRules)
  const [providerId, setProviderId] = useState<number | null>(project.defaultProviderId)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const updated = await window.api.projects.update(project.id, {
        name: name.trim(),
        userIdea: userIdea.trim(),
        targetWordCount,
        globalRules,
        defaultProviderId: providerId
      })
      onSaved(updated)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="modal-backdrop" onClick={onCancel} />
      <form className="modal modal-wide" onSubmit={submit}>
        <h3>编辑项目</h3>
        {error && <div className="error">{error}</div>}

        <label>
          项目名
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={200}
            autoFocus
          />
        </label>

        <label>
          模糊灵感
          <textarea
            rows={3}
            value={userIdea}
            onChange={(e) => setUserIdea(e.target.value)}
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
          默认 Provider
          <select
            value={providerId ?? ''}
            onChange={(e) =>
              setProviderId(e.target.value ? Number(e.target.value) : null)
            }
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
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </>
  )
}
