import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Artifact,
  NodeConfig,
  NodeDef,
  NodeRun,
  NodeStateView,
  Project,
  ProviderConfig
} from '@shared/types'
import { ChapterLoopPanel } from './ChapterLoopPanel'
import { lineDiff, type DiffOp } from '../lib/lineDiff'
import { ResizeHandle } from './ResizeHandle'
import { OutputToolbar } from './OutputToolbar'
import { EditProjectModal } from './EditProjectModal'
import { useResizable } from '../lib/useResizable'

const CHAPTER_NODE_IDS = new Set(['prewrite_check', 'chapter_write', 'chapter_review'])
// chapter_write / chapter_review 仍然作为底层节点存在（prompt 版本、provider 配置、artifacts 都从这两个 id 读写），
// 但它们不再单独出现在左侧工作流，统一并入 prewrite_check（"正文章节循环"）面板。
const HIDDEN_NODE_IDS = new Set(['chapter_write', 'chapter_review'])

interface Props {
  project: Project
  onProjectChange(): Promise<void>
  onBack(): void
}

const STATUS_LABEL: Record<NodeStateView['status'], string> = {
  empty: '未开始',
  draft: '有草稿',
  running: '运行中',
  error: '失败',
  confirmed: '已确认'
}

export function NodeWorkspaceView({ project, onProjectChange, onBack }: Props) {
  const [defs, setDefs] = useState<NodeDef[]>([])
  const [states, setStates] = useState<NodeStateView[]>([])
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null)
  const [memory, setMemory] = useState('')
  const [memoryDirty, setMemoryDirty] = useState(false)
  const [editingProject, setEditingProject] = useState(false)

  // Resizable left/right pane widths, persisted to localStorage.
  const left = useResizable('ws.left', 260, 180, 480, 'left')
  const right = useResizable('ws.right', 320, 240, 560, 'right')

  // Full-pipeline state.
  const [pipelineRunning, setPipelineRunning] = useState(false)
  const [pipelineMsg, setPipelineMsg] = useState<string>('')
  const [pipelineLog, setPipelineLog] = useState<string[]>([])
  const pipelineCurrentNodeRef = useRef<string | null>(null)
  const pipelineCancelledRef = useRef(false)

  const loadShell = useCallback(async () => {
    const [d, s, p, mem] = await Promise.all([
      window.api.nodes.listDefs(),
      window.api.nodes.listStates(project.id),
      window.api.providers.list(),
      window.api.projects.getMemory(project.id)
    ])
    const visible = d.filter((x) => !HIDDEN_NODE_IDS.has(x.id))
    setDefs(visible)
    setStates(s)
    setProviders(p)
    setMemory(mem)
    if (!activeNodeId && visible.length > 0) setActiveNodeId(visible[0]!.id)
  }, [project.id, activeNodeId])

  useEffect(() => {
    loadShell()
  }, [loadShell])

  const refreshStates = useCallback(async () => {
    setStates(await window.api.nodes.listStates(project.id))
  }, [project.id])

  const activeDef = defs.find((d) => d.id === activeNodeId) ?? null
  const activeState = states.find((s) => s.nodeId === activeNodeId) ?? null

  async function saveMemory() {
    await window.api.projects.setMemory(project.id, memory)
    setMemoryDirty(false)
  }

  // ----- Full-pipeline auto-run --------------------------------------------
  // Runs every non-manual, non-chapter AI node in step order, auto-confirms
  // each one's first AI output, then parses the outline and runs the chapter
  // loop for every chapter. Skips nodes already 'confirmed'. Manual nodes
  // (user_supplement) are left alone — empty value is treated as empty string
  // by downstream nodes.
  async function runFullPipeline() {
    const ok = window.confirm(
      '一键全流程会按顺序运行所有未确认的 AI 节点，并自动把每个节点本次的第一稿确认为最终输出，' +
        '随后解析章纲并跑完所有章节循环。耗时可能很长，期间可点「取消」中止。继续？'
    )
    if (!ok) return
    if (providers.length === 0) {
      window.alert('请先在「设置」里配置至少一个 Provider')
      return
    }
    setPipelineRunning(true)
    setPipelineMsg('准备…')
    setPipelineLog([])
    pipelineCancelledRef.current = false
    pipelineCurrentNodeRef.current = null
    const append = (s: string): void => setPipelineLog((prev) => [...prev, s].slice(-200))
    try {
      const allDefs = await window.api.nodes.listDefs()
      let stateList = await window.api.nodes.listStates(project.id)
      const aiNodes = allDefs
        .filter((d) => d.kind !== 'manual' && !CHAPTER_NODE_IDS.has(d.id))
        .sort((a, b) => a.step - b.step)

      for (const def of aiNodes) {
        if (pipelineCancelledRef.current) throw new Error('已取消')
        const s = stateList.find((x) => x.nodeId === def.id)
        if (s?.status === 'confirmed') {
          append(`第 ${def.step} 步 ${def.label} — 已确认，跳过`)
          continue
        }
        setActiveNodeId(def.id) // surface progress in left list & center pane
        setPipelineMsg(`第 ${def.step} 步：${def.label} — 运行中…`)
        append(`第 ${def.step} 步 ${def.label} — 运行中`)
        pipelineCurrentNodeRef.current = def.id
        const { artifactId } = await window.api.nodes.run({
          projectId: project.id,
          nodeId: def.id
        })
        if (pipelineCancelledRef.current) throw new Error('已取消')
        setPipelineMsg(`第 ${def.step} 步：${def.label} — 自动确认 #${artifactId}`)
        await window.api.nodes.confirm(project.id, def.id, artifactId)
        append(`第 ${def.step} 步 ${def.label} — ✓ 自动确认 #${artifactId}`)
        pipelineCurrentNodeRef.current = null
        await refreshStates()
        stateList = await window.api.nodes.listStates(project.id)
      }

      if (pipelineCancelledRef.current) throw new Error('已取消')
      setPipelineMsg('解析章纲…')
      append('从已确认大纲解析章纲…')
      await window.api.chapters.parseFromOutline(project.id)

      if (pipelineCancelledRef.current) throw new Error('已取消')
      setPipelineMsg('开始章节循环（写→审→必要时重写，每章最多 3 次）…')
      append('开始章节循环：写→审→重写')
      const results = await window.api.chapters.runAll(project.id, { maxAttempts: 3 })
      const passed = results.filter((r) => r.passed).length
      const failed = results.length - passed
      append(`章节循环结束：通过 ${passed} 章，失败 ${failed} 章`)
      setPipelineMsg(
        failed > 0
          ? `全流程结束：${passed} 章通过，${failed} 章在 3 次内未过，请去章节面板手工处置`
          : `全流程完成 ✓ 共 ${passed} 章全部通过`
      )
      await refreshStates()
      await onProjectChange()
    } catch (e) {
      const msg = (e as Error).message
      append(`× ${msg}`)
      setPipelineMsg(`已停止：${msg}`)
      await refreshStates()
    } finally {
      pipelineCurrentNodeRef.current = null
      setPipelineRunning(false)
    }
  }

  async function cancelPipeline() {
    pipelineCancelledRef.current = true
    setPipelineMsg('正在取消…')
    // Cancel whatever is currently in flight: a node run, or the chapter loop.
    const inflight = pipelineCurrentNodeRef.current
    if (inflight) {
      await window.api.nodes.cancelRun(project.id, inflight).catch(() => {})
    }
    await window.api.chapters.cancelRun(project.id).catch(() => {})
  }

  return (
    <div className="ws-root">
      <header className="ws-header">
        <button onClick={onBack} className="ghost" disabled={pipelineRunning}>
          ← 返回项目列表
        </button>
        <div className="ws-title">
          {project.name}
          <span className="hint" style={{ marginLeft: 8 }}>
            目标 {project.targetWordCount} 字
          </span>
        </div>
        <button
          className="ghost"
          onClick={() => setEditingProject(true)}
          disabled={pipelineRunning}
          title="编辑项目（名字、灵感、目标、全局规则、默认 Provider）"
        >
          ✎ 编辑
        </button>
        <div className="topbar-spacer" />
        {pipelineRunning ? (
          <button className="danger" onClick={cancelPipeline}>
            取消全流程
          </button>
        ) : (
          <button
            className="primary"
            onClick={runFullPipeline}
            title="按 1→10 顺序跑所有 AI 节点（自动确认第一稿），再解析章纲并跑完所有章节"
          >
            🚀 一键全流程
          </button>
        )}
      </header>

      {(pipelineRunning || pipelineMsg) && (
        <div className={`pipeline-banner ${pipelineRunning ? 'running' : ''}`}>
          <div className="pipeline-msg">
            <strong>{pipelineRunning ? '全流程进行中' : '全流程'}</strong>
            <span>{pipelineMsg}</span>
            {!pipelineRunning && (
              <button
                className="ghost"
                onClick={() => {
                  setPipelineMsg('')
                  setPipelineLog([])
                }}
                style={{ marginLeft: 'auto' }}
              >
                清除
              </button>
            )}
          </div>
          {pipelineLog.length > 0 && (
            <details className="pipeline-log-detail">
              <summary>历程（{pipelineLog.length} 条）</summary>
              <pre className="pipeline-log">{pipelineLog.join('\n')}</pre>
            </details>
          )}
        </div>
      )}

      <div
        className="ws-3pane"
        style={{
          gridTemplateColumns: `${left.width}px 6px 1fr 6px ${right.width}px`
        }}
      >
        <aside className="ws-left">
          <NodeList
            defs={defs}
            states={states}
            activeId={activeNodeId}
            onPick={setActiveNodeId}
          />
        </aside>

        <ResizeHandle
          onStart={left.startDrag}
          onDoubleClick={left.reset}
          title="拖动调整左侧宽度（双击重置）"
        />

        <section className="ws-center">
          {activeDef && activeState ? (
            CHAPTER_NODE_IDS.has(activeDef.id) ? (
              <ChapterLoopPanel
                key={activeDef.id}
                project={project}
                def={activeDef}
                providers={providers}
                onChanged={async () => {
                  await refreshStates()
                  await onProjectChange()
                }}
              />
            ) : (
              <NodePane
                key={activeDef.id}
                project={project}
                def={activeDef}
                state={activeState}
                providers={providers}
                onChanged={async () => {
                  await refreshStates()
                  await onProjectChange()
                }}
              />
            )
          ) : (
            <div className="placeholder">选择左侧节点开始工作</div>
          )}
        </section>

        <ResizeHandle
          onStart={right.startDrag}
          onDoubleClick={right.reset}
          title="拖动调整右侧宽度（双击重置）"
        />

        <aside className="ws-right">
          {activeDef && activeDef.id !== 'prewrite_check' && (
            <NodeConfigPane
              key={activeDef.id}
              project={project}
              def={activeDef}
              providers={providers}
            />
          )}
          <div className="memory-pane">
            <div className="memory-header">
              <h4>项目记忆</h4>
              {memoryDirty && (
                <button className="primary" onClick={saveMemory}>
                  保存
                </button>
              )}
            </div>
            <textarea
              value={memory}
              onChange={(e) => {
                setMemory(e.target.value)
                setMemoryDirty(true)
              }}
              placeholder="稳定可继承的项目记忆。每次确认节点后可手动整理到这里。"
              rows={8}
            />
          </div>
        </aside>
      </div>

      {editingProject && (
        <EditProjectModal
          project={project}
          providers={providers}
          onCancel={() => setEditingProject(false)}
          onSaved={async () => {
            setEditingProject(false)
            await onProjectChange()
          }}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Left pane: node list
// ---------------------------------------------------------------------------

function NodeList({
  defs,
  states,
  activeId,
  onPick
}: {
  defs: NodeDef[]
  states: NodeStateView[]
  activeId: string | null
  onPick(id: string): void
}) {
  return (
    <ul className="nodelist">
      {defs.map((d) => {
        const s = states.find((x) => x.nodeId === d.id)
        const status = s?.status ?? 'empty'
        return (
          <li
            key={d.id}
            className={`nodelist-item status-${status} ${activeId === d.id ? 'active' : ''}`}
            onClick={() => onPick(d.id)}
          >
            <div className="nodelist-row1">
              <span className="step">{d.step}.</span>
              <span className="label">{d.label}</span>
            </div>
            <div className="nodelist-row2">
              <span className={`status-pill status-${status}`}>{STATUS_LABEL[status]}</span>
              <span className="kind">{d.kind === 'manual' ? '人工' : 'AI'}</span>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

// ---------------------------------------------------------------------------
// Center pane: per-node workspace
// ---------------------------------------------------------------------------

function NodePane({
  project,
  def,
  state,
  providers,
  onChanged
}: {
  project: Project
  def: NodeDef
  state: NodeStateView
  providers: ProviderConfig[]
  onChanged(): Promise<void>
}) {
  const [prompt, setPrompt] = useState('')
  const [promptDirty, setPromptDirty] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)

  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [runs, setRuns] = useState<NodeRun[]>([])
  const [viewing, setViewing] = useState<Artifact | null>(null)
  const [editingContent, setEditingContent] = useState<string | null>(null)
  const [revisionInstruction, setRevisionInstruction] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [streamText, setStreamText] = useState<string>('')
  const [streamActive, setStreamActive] = useState(false)
  const [diffAgainstId, setDiffAgainstId] = useState<number | null>(null)
  const paneRef = useRef<HTMLDivElement | null>(null)

  const reload = useCallback(async () => {
    const [tpl, arts, rs] = await Promise.all([
      window.api.nodes.getCurrentPrompt(project.id, def.id),
      window.api.nodes.listArtifacts(project.id, def.id),
      window.api.nodes.listRuns(project.id, def.id)
    ])
    setPrompt(tpl)
    setPromptDirty(false)
    setArtifacts(arts)
    setRuns(rs)
    setViewing(arts[0] ?? null)
    setEditingContent(null)
  }, [project.id, def.id])

  useEffect(() => {
    reload()
  }, [reload])

  // Subscribe to streaming AI output for this node.
  useEffect(() => {
    const off = window.api.events.onNodeStream((e) => {
      if (e.projectId !== project.id || e.nodeId !== def.id) return
      if (e.phase === 'start') {
        setStreamText('')
        setStreamActive(true)
      } else if (e.phase === 'chunk' && e.chunk) {
        setStreamText((prev) => prev + e.chunk)
      } else if (e.phase === 'done' || e.phase === 'error') {
        setStreamActive(false)
      }
    })
    return off
  }, [project.id, def.id])

  const isManual = def.kind === 'manual'
  const noProviderConfigured =
    !isManual && providers.length === 0

  async function onSavePrompt() {
    await window.api.nodes.setPrompt(project.id, def.id, prompt)
    setPromptDirty(false)
  }

  async function onRun() {
    setRunning(true)
    setError(null)
    setStreamText('')
    try {
      if (promptDirty) await onSavePrompt()
      await window.api.nodes.run({
        projectId: project.id,
        nodeId: def.id,
        revisionInstruction: revisionInstruction.trim() || undefined
      })
      setRevisionInstruction('')
      await reload()
      await onChanged()
    } catch (e) {
      setError((e as Error).message)
      await reload()
      await onChanged()
    } finally {
      setRunning(false)
    }
  }

  async function onCancel() {
    await window.api.nodes.cancelRun(project.id, def.id)
  }

  async function onSaveEdit() {
    if (editingContent == null) return
    await window.api.nodes.saveManualEdit(project.id, def.id, editingContent)
    await reload()
    await onChanged()
  }

  async function onSaveUserInput() {
    if (editingContent == null) return
    await window.api.nodes.saveUserInput(project.id, def.id, editingContent)
    await reload()
    await onChanged()
  }

  async function onConfirm() {
    if (!viewing) {
      setError('请先选中一个版本再确认')
      return
    }
    try {
      // Confirm the artifact the user is currently viewing, not blindly the latest one.
      await window.api.nodes.confirm(project.id, def.id, viewing.id)
      await reload()
      await onChanged()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function onUnconfirm() {
    if (!confirm('确定要取消「已确认」状态吗？这会删除最新的确认稿，下游节点将看不到该确认。')) {
      return
    }
    try {
      const ok = await window.api.nodes.unconfirm(project.id, def.id)
      if (!ok) setError('当前节点没有确认稿可取消')
      await reload()
      await onChanged()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // Keyboard shortcuts when focus is anywhere within this NodePane.
  // Ctrl+Enter / Cmd+Enter — run (or save & run if prompt dirty)
  // Ctrl+S      / Cmd+S     — save prompt (when shown & dirty)
  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    const handler = (e: KeyboardEvent): void => {
      const ctrl = e.ctrlKey || e.metaKey
      if (!ctrl) return
      if (e.key === 'Enter') {
        if (isManual || running || noProviderConfigured) return
        e.preventDefault()
        void onRun()
      } else if (e.key.toLowerCase() === 's') {
        if (!showPrompt || !promptDirty) return
        e.preventDefault()
        void onSavePrompt()
      }
    }
    el.addEventListener('keydown', handler)
    return () => el.removeEventListener('keydown', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isManual,
    running,
    noProviderConfigured,
    showPrompt,
    promptDirty,
    revisionInstruction,
    prompt
  ])

  const diffAgainst = diffAgainstId != null ? artifacts.find((a) => a.id === diffAgainstId) ?? null : null
  const diffOps: DiffOp[] = viewing && diffAgainst ? lineDiff(diffAgainst.content, viewing.content) : []

  return (
    <div className="nodepane" ref={paneRef} tabIndex={-1}>
      <header className="nodepane-header">
        <div>
          <h3>
            <span className="step">{def.step}.</span> {def.label}
          </h3>
          {def.hint && <p className="hint">{def.hint}</p>}
        </div>
        <div className="nodepane-actions">
          <span className={`status-pill status-${state.status}`}>{STATUS_LABEL[state.status]}</span>
          {!isManual && (
            <>
              <button onClick={() => setShowPrompt((v) => !v)}>
                {showPrompt ? '收起 Prompt' : '查看 Prompt'}
              </button>
              {running ? (
                <button className="danger" onClick={onCancel}>
                  取消运行
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={noProviderConfigured}
                  onClick={onRun}
                  title="Ctrl+Enter"
                >
                  {revisionInstruction.trim() ? '按修改意见重写' : '运行'}
                </button>
              )}
            </>
          )}
          <button
            onClick={onConfirm}
            disabled={!viewing}
            title={
              viewing
                ? `把当前查看的版本 #${viewing.id}（${kindLabel(viewing.kind)}）确认为本节点的最终输出`
                : '请先在「版本历史」里点选一个版本'
            }
          >
            {viewing ? `确认这一版（#${viewing.id}）→` : '确认 →'}
          </button>
          {state.status === 'confirmed' && (
            <button
              className="danger"
              onClick={onUnconfirm}
              title="删除最新的确认稿，下游节点将不再读取该确认"
            >
              取消确认
            </button>
          )}
        </div>
      </header>

      {error && <div className="error">{error}</div>}
      {noProviderConfigured && (
        <div className="warn-banner">⚠ 没有 Provider，去「设置」建一个再回来跑。</div>
      )}

      {!isManual && showPrompt && (
        <div className="prompt-editor">
          <div className="memory-header">
            <h4>当前 Prompt 模板（可编辑，使用 {'{{var}}'} 占位符）</h4>
            {promptDirty && (
              <button className="primary" onClick={onSavePrompt}>
                保存为新版本
              </button>
            )}
          </div>
          <textarea
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value)
              setPromptDirty(true)
            }}
            rows={14}
            spellCheck={false}
          />
          <small className="hint">
            可用变量：{'{{userIdea}} {{globalRules}} {{targetWordCount}} {{projectMemory}} {{revisionInstruction}}'}
            ；以及上游 deps：{def.deps.map((d) => `{{deps.${d}}}`).join(' ') || '(无)'}
          </small>
        </div>
      )}

      {isManual ? (
        <ManualNodePanel
          artifacts={artifacts}
          editingContent={editingContent}
          setEditingContent={setEditingContent}
          onSave={onSaveUserInput}
        />
      ) : (
        <>
          {(streamActive || (running && streamText)) && (
            <div className="output-pane streaming">
              <div className="memory-header">
                <h4>
                  正在生成…
                  <span className="hint" style={{ marginLeft: 6 }}>
                    {streamText.length} 字符
                  </span>
                </h4>
                <span className="status-pill status-running">streaming</span>
              </div>
              <pre className="output-view">{streamText || '⏳ 等待第一段输出…'}</pre>
            </div>
          )}
          <div className="output-pane">
            <div className="memory-header">
              <h4>当前输出</h4>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                {viewing && editingContent === null && (
                  <>
                    <label className="hint" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      对比：
                      <select
                        value={diffAgainstId ?? ''}
                        onChange={(e) =>
                          setDiffAgainstId(e.target.value === '' ? null : Number(e.target.value))
                        }
                      >
                        <option value="">—</option>
                        {artifacts
                          .filter((a) => a.id !== viewing.id)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              #{a.id} · {kindLabel(a.kind)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <button onClick={() => setEditingContent(viewing.content)}>编辑</button>
                  </>
                )}
                {editingContent !== null && (
                  <>
                    <button onClick={() => setEditingContent(null)}>取消编辑</button>
                    <button className="primary" onClick={onSaveEdit}>
                      保存为新版本
                    </button>
                  </>
                )}
              </div>
            </div>
            {editingContent !== null ? (
              <textarea
                value={editingContent}
                onChange={(e) => setEditingContent(e.target.value)}
                rows={18}
                spellCheck={false}
              />
            ) : viewing && diffAgainst ? (
              <DiffView ops={diffOps} leftLabel={`#${diffAgainst.id} ${kindLabel(diffAgainst.kind)}`} rightLabel={`#${viewing.id} ${kindLabel(viewing.kind)}`} />
            ) : viewing ? (
              <pre className="output-view">{viewing.content}</pre>
            ) : (
              <div className="placeholder-inline">还没有输出。点上方「运行」生成第一版。</div>
            )}
            {viewing && editingContent === null && !diffAgainst && (
              <div style={{ marginTop: 6 }}>
                <OutputToolbar text={viewing.content} />
              </div>
            )}
            {viewing && (
              <small className="hint">
                正在查看 #{viewing.id} · {viewing.kind} · {viewing.createdAt}
                {diffAgainst && ` · 对比 #${diffAgainst.id}`}
              </small>
            )}
          </div>

          <div className="revision-pane">
            <h4>修改意见（让 AI 按你的指示重写当前节点）</h4>
            <textarea
              value={revisionInstruction}
              onChange={(e) => setRevisionInstruction(e.target.value)}
              rows={3}
              placeholder="例：开场太平淡，给一个具体的环境细节做钩子；删掉第二段的内心独白。"
            />
          </div>
        </>
      )}

      <div className="history-pane">
        <h4>版本历史</h4>
        <ul className="history-list">
          {artifacts.map((a) => (
            <li
              key={a.id}
              className={viewing?.id === a.id ? 'active' : ''}
              onClick={() => {
                setViewing(a)
                setEditingContent(null)
              }}
            >
              <span className={`badge kind-${a.kind}`}>{kindLabel(a.kind)}</span>
              <span className="hint">#{a.id}</span>
              <span className="snippet">{a.content.slice(0, 60).replace(/\n/g, ' ')}</span>
              <span className="hint" style={{ marginLeft: 'auto' }}>
                {a.createdAt.slice(5, 16).replace('T', ' ')}
              </span>
            </li>
          ))}
          {artifacts.length === 0 && <li className="empty">暂无历史</li>}
        </ul>
        {runs[0] && (
          <small className="hint">
            最近一次运行：#{runs[0].id} · {runs[0].status}
            {runs[0].durationMs ? ` · ${runs[0].durationMs}ms` : ''}
            {runs[0].promptTokens != null
              ? ` · prompt ${runs[0].promptTokens} tok / completion ${runs[0].completionTokens ?? '?'} tok`
              : ''}
            {runs[0].error && ` · 错误：${runs[0].error}`}
          </small>
        )}
      </div>
    </div>
  )
}

function kindLabel(k: Artifact['kind']): string {
  switch (k) {
    case 'ai_output': return 'AI 生成'
    case 'ai_revision': return 'AI 重写'
    case 'manual_edit': return '人工编辑'
    case 'user_input': return '用户输入'
    case 'confirmed': return '确认稿'
  }
}

function DiffView({
  ops,
  leftLabel,
  rightLabel
}: {
  ops: DiffOp[]
  leftLabel: string
  rightLabel: string
}) {
  return (
    <div className="diff-view">
      <div className="diff-header">
        <span className="diff-side-label diff-side-left">— {leftLabel}</span>
        <span className="diff-side-label diff-side-right">+ {rightLabel}</span>
      </div>
      <div className="diff-body">
        {ops.map((op, i) => {
          if (op.kind === 'eq') {
            return (
              <div key={i} className="diff-row diff-eq">
                <span className="diff-cell diff-left">{op.left}</span>
                <span className="diff-cell diff-right">{op.right}</span>
              </div>
            )
          }
          if (op.kind === 'del') {
            return (
              <div key={i} className="diff-row diff-del">
                <span className="diff-cell diff-left">{op.left}</span>
                <span className="diff-cell diff-right" />
              </div>
            )
          }
          return (
            <div key={i} className="diff-row diff-add">
              <span className="diff-cell diff-left" />
              <span className="diff-cell diff-right">{op.right}</span>
            </div>
          )
        })}
        {ops.length === 0 && <div className="placeholder-inline">两侧内容相同</div>}
      </div>
    </div>
  )
}

function ManualNodePanel({
  artifacts,
  editingContent,
  setEditingContent,
  onSave
}: {
  artifacts: Artifact[]
  editingContent: string | null
  setEditingContent(v: string | null): void
  onSave(): Promise<void>
}) {
  const latest = artifacts[0]
  const value = editingContent ?? latest?.content ?? ''
  const dirty = editingContent !== null && editingContent !== (latest?.content ?? '')

  return (
    <div className="output-pane">
      <div className="memory-header">
        <h4>用户输入（粘贴资料、引用、参考段落，作为下游节点的真实素材）</h4>
        {dirty && (
          <button className="primary" onClick={onSave}>
            保存
          </button>
        )}
      </div>
      <textarea
        value={value}
        onChange={(e) => setEditingContent(e.target.value)}
        rows={16}
        spellCheck={false}
        placeholder="粘贴你的资料…（可以留空：本节点不是必填，下游运行时会按空字符串处理）"
      />
      <small className="hint">
        本节点非必填。即使空着也不会阻塞下游运行；保存后再点「确认」可把内容定型，下游可作为
        {' {{deps.user_supplement}} '} 引用。
      </small>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Right pane: per-node config
// ---------------------------------------------------------------------------

function NodeConfigPane({
  project,
  def,
  providers
}: {
  project: Project
  def: NodeDef
  providers: ProviderConfig[]
}) {
  const [cfg, setCfg] = useState<NodeConfig | null>(null)

  useEffect(() => {
    window.api.nodes.getConfig(project.id, def.id).then(setCfg)
  }, [project.id, def.id])

  async function patch(p: Partial<NodeConfig>) {
    const next = await window.api.nodes.setConfig(project.id, def.id, p)
    setCfg(next)
  }

  if (!cfg) return <div className="config-pane">加载中…</div>

  const effectiveProviderId = cfg.providerId ?? project.defaultProviderId

  return (
    <div className="config-pane">
      <h4>节点配置</h4>
      <label>
        Provider
        <select
          value={cfg.providerId ?? ''}
          onChange={(e) =>
            patch({ providerId: e.target.value ? Number(e.target.value) : null })
          }
        >
          <option value="">（用项目默认）</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.model})
            </option>
          ))}
        </select>
        <small className="hint">
          实际使用：
          {effectiveProviderId
            ? providers.find((p) => p.id === effectiveProviderId)?.name ?? '(已删除)'
            : '⚠ 未设默认'}
        </small>
      </label>

      <label>
        Temperature
        <input
          type="number"
          min={0}
          max={2}
          step={0.1}
          value={cfg.temperature ?? ''}
          onChange={(e) =>
            patch({ temperature: e.target.value === '' ? null : Number(e.target.value) })
          }
          placeholder="默认 0.7"
        />
      </label>

      <label>
        Max tokens
        <input
          type="number"
          min={1}
          max={200000}
          value={cfg.maxTokens ?? ''}
          onChange={(e) =>
            patch({ maxTokens: e.target.value === '' ? null : Number(e.target.value) })
          }
          placeholder="不限"
        />
      </label>

      <label>
        Top P
        <input
          type="number"
          min={0}
          max={1}
          step={0.05}
          value={cfg.topP ?? ''}
          onChange={(e) => patch({ topP: e.target.value === '' ? null : Number(e.target.value) })}
          placeholder="默认 1.0"
        />
      </label>

      <details className="deps-detail">
        <summary>依赖的上游节点</summary>
        <ul className="deps-list">
          {def.deps.length === 0 && <li className="hint">无（项目入口节点）</li>}
          {def.deps.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      </details>
    </div>
  )
}
