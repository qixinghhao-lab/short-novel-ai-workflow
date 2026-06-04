import { useState, type FormEvent } from 'react'
import type {
  ProviderConfig,
  ProviderConfigInput,
  ProviderKind
} from '@shared/types'

interface Props {
  initial: ProviderConfig | null
  onCancel(): void
  onSave(input: ProviderConfigInput): void
}

const PRESETS: Record<ProviderKind, { baseUrl: string; model: string }> = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  'openai-compatible': { baseUrl: '', model: '' }
}

export function ProviderForm({ initial, onCancel, onSave }: Props) {
  const [name, setName] = useState(initial?.name ?? '')
  const [kind, setKind] = useState<ProviderKind>(initial?.kind ?? 'deepseek')
  const [baseUrl, setBaseUrl] = useState(
    initial?.baseUrl ?? PRESETS[initial?.kind ?? 'deepseek'].baseUrl
  )
  const [model, setModel] = useState(
    initial?.model ?? PRESETS[initial?.kind ?? 'deepseek'].model
  )
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)

  const [models, setModels] = useState<string[]>([])
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchMsg, setFetchMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  function onKindChange(k: ProviderKind) {
    setKind(k)
    if (!initial) {
      setBaseUrl(PRESETS[k].baseUrl)
      setModel(PRESETS[k].model)
    }
    // Different provider → previous list is stale.
    setModels([])
    setFetchMsg(null)
  }

  async function fetchModels() {
    setFetchingModels(true)
    setFetchMsg(null)
    try {
      const useExisting = initial && !apiKey
      const result = useExisting
        ? await window.api.providers.fetchModelsForExisting(initial.id)
        : await window.api.providers.fetchModels({ baseUrl, apiKey })
      if (result.ok) {
        setModels(result.ids)
        setFetchMsg({ kind: 'ok', text: `已拉取 ${result.ids.length} 个模型` })
        // Auto-fill if model is empty or not in the list.
        if (!model && result.ids[0]) setModel(result.ids[0])
      } else {
        setModels([])
        setFetchMsg({ kind: 'error', text: result.error ?? '拉取失败' })
      }
    } catch (e) {
      setFetchMsg({ kind: 'error', text: (e as Error).message })
    } finally {
      setFetchingModels(false)
    }
  }

  function onModelClick(m: string) {
    setModel(m)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    const input: ProviderConfigInput = { name, kind, baseUrl, model }
    if (apiKey) input.apiKey = apiKey
    onSave(input)
  }

  const canFetch = !fetchingModels && !!baseUrl && (!!apiKey || !!initial)

  return (
    <form className="provider-form modal" onSubmit={submit}>
      <h3>{initial ? '编辑 Provider' : '新建 Provider'}</h3>

      <label>
        名称
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
          autoFocus
        />
      </label>

      <label>
        类型
        <select
          value={kind}
          onChange={(e) => onKindChange(e.target.value as ProviderKind)}
        >
          <option value="deepseek">DeepSeek</option>
          <option value="openai-compatible">OpenAI-compatible (第三方)</option>
        </select>
      </label>

      <label>
        Base URL
        <input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          required
          placeholder="https://api.deepseek.com/v1"
          spellCheck={false}
        />
        <small className="hint">需要包含 /v1 这种前缀；后面会拼 /chat/completions</small>
      </label>

      <label>
        API Key {initial && <span className="hint">（留空表示不修改）</span>}
        <div className="key-row">
          <input
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            required={!initial}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="toggle"
            onClick={() => setShowKey((s) => !s)}
          >
            {showKey ? '隐藏' : '显示'}
          </button>
        </div>
      </label>

      <label>
        Model
        <div className="key-row">
          <input
            list="model-options"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            required
            placeholder="deepseek-chat"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={fetchModels}
            disabled={!canFetch}
            title={
              !baseUrl
                ? '请先填 Base URL'
                : !apiKey && !initial
                  ? '请先填 API Key'
                  : '从 /models 接口拉取可用模型'
            }
          >
            {fetchingModels ? '拉取中…' : '拉取'}
          </button>
        </div>
        <datalist id="model-options">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        {fetchMsg && (
          <small className={fetchMsg.kind === 'ok' ? 'ok-text' : 'error-inline'}>
            {fetchMsg.text}
          </small>
        )}
        {models.length > 0 && (
          <div className="model-chips">
            {models.slice(0, 30).map((m) => (
              <button
                key={m}
                type="button"
                className={m === model ? 'chip active' : 'chip'}
                onClick={() => onModelClick(m)}
              >
                {m}
              </button>
            ))}
            {models.length > 30 && (
              <span className="hint">… 还有 {models.length - 30} 个，可在输入框里搜索</span>
            )}
          </div>
        )}
      </label>

      <div className="form-actions">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="primary">
          保存
        </button>
      </div>
    </form>
  )
}
