import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ChapterDraft,
  ChapterLoopResult,
  ChapterPlan,
  ChapterProgressEvent,
  ChapterReview,
  ChapterStatus,
  NodeConfig,
  NodeDef,
  Project,
  ProviderConfig
} from '@shared/types'

interface Props {
  project: Project
  def: NodeDef
  providers: ProviderConfig[]
  onChanged(): Promise<void>
}

export function ChapterLoopPanel({ project, def, providers, onChanged }: Props) {
  const [chapters, setChapters] = useState<ChapterStatus[] | null>(null)
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [drafts, setDrafts] = useState<ChapterDraft[]>([])
  const [reviews, setReviews] = useState<ChapterReview[]>([])
  const [viewingDraft, setViewingDraft] = useState<ChapterDraft | null>(null)
  const [viewingReview, setViewingReview] = useState<ChapterReview | null>(null)

  const [maxAttempts, setMaxAttempts] = useState(3)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<string>('')
  const [results, setResults] = useState<ChapterLoopResult[]>([])
  const [error, setError] = useState<string | null>(null)

  const [showPromptId, setShowPromptId] = useState<string | null>(null)
  const [promptText, setPromptText] = useState('')
  const [promptDirty, setPromptDirty] = useState(false)

  const [manuscript, setManuscript] = useState<string>('')
  const [editingPlan, setEditingPlan] = useState(false)

  // Live streaming + progress.
  const [streamPhase, setStreamPhase] = useState<'idle' | 'write' | 'review'>('idle')
  const [streamText, setStreamText] = useState('')
  const [streamChapter, setStreamChapter] = useState<number | null>(null)
  const [streamAttempt, setStreamAttempt] = useState<number | null>(null)
  const [progressLog, setProgressLog] = useState<
    Array<{ chapterIndex: number; attempt: number; phase: string; message?: string; ts: number }>
  >([])
  const progressLogRef = useRef<HTMLDivElement | null>(null)

  const loadChapters = useCallback(async () => {
    try {
      const list = await window.api.chapters.list(project.id)
      setChapters(list)
      if (selectedIndex == null && list.length > 0) {
        // Default to next un-passed; if all passed, last one.
        const next = list.find((s) => !s.passed) ?? list[list.length - 1]
        setSelectedIndex(next.chapter.chapterIndex)
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }, [project.id, selectedIndex])

  const loadAttempts = useCallback(async () => {
    if (selectedIndex == null) return
    const [d, r] = await Promise.all([
      window.api.chapters.listDrafts(project.id, selectedIndex),
      window.api.chapters.listReviews(project.id, selectedIndex)
    ])
    setDrafts(d)
    setReviews(r)
    setViewingDraft(d[0] ?? null)
    setViewingReview(r[0] ?? null)
  }, [project.id, selectedIndex])

  const loadManuscript = useCallback(async () => {
    setManuscript(await window.api.chapters.getManuscript(project.id))
  }, [project.id])

  useEffect(() => {
    loadChapters()
    loadManuscript()
  }, [loadChapters, loadManuscript])

  useEffect(() => {
    loadAttempts()
    setEditingPlan(false)
  }, [loadAttempts])

  // Subscribe to chapter-loop progress events.
  useEffect(() => {
    const off = window.api.events.onChapterProgress((e: ChapterProgressEvent) => {
      if (e.projectId !== project.id) return
      setStreamChapter(e.chapterIndex)
      setStreamAttempt(e.attempt)
      switch (e.phase) {
        case 'write_start':
          setStreamPhase('write')
          setStreamText('')
          break
        case 'review_start':
          setStreamPhase('review')
          setStreamText('')
          break
        case 'write_chunk':
        case 'review_chunk':
          if (e.chunk) setStreamText((p) => p + e.chunk)
          break
        case 'write_done':
        case 'review_done':
        case 'passed':
        case 'failed':
        case 'aborted':
        case 'rewrite_planned':
          setProgressLog((prev) =>
            [
              ...prev,
              {
                chapterIndex: e.chapterIndex,
                attempt: e.attempt,
                phase: e.phase,
                message: e.message,
                ts: Date.now()
              }
            ].slice(-200)
          )
          if (e.phase === 'passed' || e.phase === 'failed' || e.phase === 'aborted') {
            setStreamPhase('idle')
          }
          break
      }
    })
    return off
  }, [project.id])

  // Auto-scroll the progress log when it grows.
  useEffect(() => {
    const el = progressLogRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [progressLog.length])

  // Keyboard shortcuts.
  // Ctrl/Cmd+Enter — run selected chapter (or "next" if no selection).
  // Ctrl/Cmd+S     — save prompt when prompt editor is open and dirty.
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      const ctrl = e.ctrlKey || e.metaKey
      if (!ctrl) return
      if (e.key === 'Enter') {
        if (running || noProvider || !chapters || chapters.length === 0) return
        e.preventDefault()
        void onRunOne(selectedIndex ?? undefined)
      } else if (e.key.toLowerCase() === 's') {
        if (!showPromptId || !promptDirty) return
        e.preventDefault()
        void savePrompt()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, chapters, selectedIndex, showPromptId, promptDirty, providers.length])

  async function onParseOutline() {
    setError(null)
    try {
      await window.api.chapters.parseFromOutline(project.id)
      await loadChapters()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function onRunOne(chapterIndex?: number) {
    setRunning(true)
    setError(null)
    setProgressLog([])
    setStreamText('')
    setStreamPhase('idle')
    setProgress(
      chapterIndex
        ? `正在运行第 ${chapterIndex} 章循环…（写 → 审 → 不通过则重写，最多 ${maxAttempts} 次）`
        : `正在运行下一章循环…（最多 ${maxAttempts} 次重写尝试）`
    )
    try {
      const r = await window.api.chapters.runOne(project.id, {
        maxAttempts,
        chapterIndex
      })
      setResults((prev) => [r, ...prev].slice(0, 20))
      await loadChapters()
      await loadAttempts()
      await loadManuscript()
      await onChanged()
      if (r.chapterIndex) setSelectedIndex(r.chapterIndex)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setRunning(false)
      setProgress('')
    }
  }

  async function onRunAll() {
    setRunning(true)
    setError(null)
    setProgressLog([])
    setStreamText('')
    setStreamPhase('idle')
    setProgress(`正在自动跑完所有未通过章节…（每章最多 ${maxAttempts} 次重写）`)
    try {
      const rs = await window.api.chapters.runAll(project.id, { maxAttempts })
      setResults((prev) => [...rs, ...prev].slice(0, 30))
      await loadChapters()
      await loadAttempts()
      await loadManuscript()
      await onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setRunning(false)
      setProgress('')
    }
  }

  async function onCancel() {
    await window.api.chapters.cancelRun(project.id)
  }

  async function onExport(format: 'txt' | 'md') {
    setError(null)
    try {
      const r = await window.api.chapters.exportManuscript(project.id, format)
      if (r.path) setProgress(`已导出：${r.path}`)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function onManualOverride() {
    if (!viewingReview) return
    if (!confirm(`手动标记第 ${viewingReview.chapterIndex} 章第 ${viewingReview.attempt} 次审查为通过？将记录为 manual override。`))
      return
    await window.api.chapters.manualOverride(viewingReview.id)
    await loadChapters()
    await loadAttempts()
    await loadManuscript()
  }

  async function loadPrompt(nodeId: string) {
    const t = await window.api.nodes.getCurrentPrompt(project.id, nodeId)
    setPromptText(t)
    setPromptDirty(false)
    setShowPromptId(nodeId)
  }

  async function savePrompt() {
    if (!showPromptId) return
    await window.api.nodes.setPrompt(project.id, showPromptId, promptText)
    setPromptDirty(false)
  }

  const noProvider = providers.length === 0
  const selected =
    chapters?.find((c) => c.chapter.chapterIndex === selectedIndex) ?? null

  async function onPlanUpdated(planId: number, patch: Partial<ChapterPlan>): Promise<void> {
    await window.api.chapters.updatePlan(planId, patch)
    await loadChapters()
  }

  return (
    <div className="nodepane">
      <header className="nodepane-header">
        <div>
          <h3>
            <span className="step">{def.step}.</span> 正文章节循环
          </h3>
          <p className="hint">
            写 → 自检 → 不通过则按定向方向重写 → 再自检；通过即并入全文，进入下一章。
            通过的硬标准来自审查节点 prompt 里的判定规则（用 txt 文件里的 22 项自检）。
          </p>
        </div>
        <div className="nodepane-actions">
          <label className="inline-num">
            最多重写
            <input
              type="number"
              min={1}
              max={6}
              value={maxAttempts}
              onChange={(e) => setMaxAttempts(Math.max(1, Math.min(6, Number(e.target.value))))}
              disabled={running}
            />
            次
          </label>
          <button onClick={() => loadPrompt('chapter_write')} disabled={running}>
            写作 Prompt
          </button>
          <button onClick={() => loadPrompt('chapter_review')} disabled={running}>
            自检 Prompt
          </button>
          {running ? (
            <button className="danger" onClick={onCancel}>
              取消运行
            </button>
          ) : (
            <>
              <button
                className="primary"
                onClick={() => onRunOne()}
                disabled={noProvider || !chapters || chapters.length === 0}
                title="跑下一章（自动选未通过的最早一章）"
              >
                运行下一章循环
              </button>
              <button
                onClick={onRunAll}
                disabled={noProvider || !chapters || chapters.length === 0}
                title="自动跑完所有未通过章节"
              >
                自动跑完全部
              </button>
            </>
          )}
          <button
            onClick={() => onExport('md')}
            disabled={running || !manuscript}
            title="把所有已通过章节导出为 Markdown"
          >
            导出 Markdown
          </button>
          <button
            onClick={() => onExport('txt')}
            disabled={running || !manuscript}
            title="把所有已通过章节导出为纯文本"
          >
            导出 TXT
          </button>
        </div>
      </header>

      {progress && <div className="warn-banner">{progress}</div>}
      {error && <div className="error">{error}</div>}
      {noProvider && (
        <div className="warn-banner">⚠ 没有 Provider，去「设置」建一个再回来跑。</div>
      )}

      <LoopRoleConfig project={project} providers={providers} />
      <div className="hint" style={{ margin: '4px 2px 0', fontSize: 12 }}>
        ℹ 写作和自检可以选不同模型，互不影响。记忆继承（项目记忆 + 前 3 章 memoryUpdate）由数据库统一管理，
        与具体模型无关 —— 换模型不会丢上下文。
      </div>

      {(running || progressLog.length > 0) && (
        <div className="output-pane">
          <div className="memory-header">
            <h4>
              运行进度
              {streamChapter != null && (
                <span className="hint" style={{ marginLeft: 6 }}>
                  · 当前：第 {streamChapter} 章 第 {streamAttempt} 次
                  {streamPhase === 'write' && ' · 正在写正文'}
                  {streamPhase === 'review' && ' · 正在自检'}
                </span>
              )}
            </h4>
            {running && (
              <span className="status-pill status-running">
                {streamText.length > 0 ? `${streamText.length} 字符` : '等待响应…'}
              </span>
            )}
          </div>
          {streamPhase !== 'idle' && (
            <pre className={`output-view ${streamPhase === 'review' ? 'small' : ''}`}>
              {streamText || '⏳ 等待第一段输出…'}
            </pre>
          )}
          <div className="progress-log" ref={progressLogRef}>
            {progressLog.map((p, i) => (
              <div key={i} className={`progress-line phase-${p.phase}`}>
                <span className="hint">第 {p.chapterIndex} 章 #{p.attempt}</span>
                <span className="phase-label">{phaseLabel(p.phase)}</span>
                {p.message && <span className="msg">{p.message}</span>}
              </div>
            ))}
            {progressLog.length === 0 && (
              <div className="hint">等待主进程发回事件…</div>
            )}
          </div>
        </div>
      )}

      {showPromptId && (
        <div className="prompt-editor">
          <div className="memory-header">
            <h4>
              {showPromptId === 'chapter_write' ? '写作' : '自检'} Prompt 模板
            </h4>
            <div style={{ display: 'flex', gap: 6 }}>
              {promptDirty && (
                <button className="primary" onClick={savePrompt}>
                  保存为新版本
                </button>
              )}
              <button onClick={() => setShowPromptId(null)}>关闭</button>
            </div>
          </div>
          <textarea
            value={promptText}
            onChange={(e) => {
              setPromptText(e.target.value)
              setPromptDirty(true)
            }}
            rows={20}
            spellCheck={false}
          />
          <small className="hint">
            可用变量：{'{{globalRules}} {{projectMemory}} {{deps.detailed_chars}} {{deps.full_outline}} '}
            {'{{chapterIndex}} {{totalChapters}} {{chapterTitle}} {{chapterWordTarget}} {{povCharacter}} '}
            {'{{chapterPurpose}} {{openingHook}} {{endingBeat}} {{involvedCharacters}} {{foreshadow}} '}
            {'{{callbacks}} {{bannedInChapter}} {{previousChapterEnding}} {{revisionInstruction}}'}
            ；自检 prompt 额外可用 {'{{chapterContent}}'}
          </small>
        </div>
      )}

      {/* Chapter list */}
      {chapters == null ? (
        <div className="placeholder-inline">加载章节中…</div>
      ) : chapters.length === 0 ? (
        <div className="output-pane">
          <p>还没有章节计划。请先确保第 10 步「全方位统筹大纲」已生成 JSON 并确认。</p>
          <button className="primary" onClick={onParseOutline}>
            从已确认大纲解析章节
          </button>
        </div>
      ) : (
        <>
          <div className="chapter-grid">
            {chapters.map((c) => {
              const status = c.passed ? 'passed' : c.attempts > 0 ? 'failing' : 'pending'
              return (
                <button
                  key={c.chapter.id}
                  type="button"
                  className={`chapter-card status-${status} ${selectedIndex === c.chapter.chapterIndex ? 'active' : ''}`}
                  onClick={() => setSelectedIndex(c.chapter.chapterIndex)}
                >
                  <div className="chapter-row1">
                    <span className="step">第 {c.chapter.chapterIndex} 章</span>
                    <span className={`status-pill chapter-status-${status}`}>
                      {c.passed
                        ? c.passedManually
                          ? '手动通过'
                          : '已通过'
                        : c.attempts > 0
                          ? `${c.attempts} 次未过`
                          : '未开始'}
                    </span>
                  </div>
                  <div className="chapter-title">{c.chapter.title}</div>
                  <div className="chapter-meta">
                    {c.chapter.wordTarget} 字 · {c.chapter.povCharacter || '无视角'}
                  </div>
                </button>
              )
            })}
            <button type="button" className="chapter-card chapter-reparse" onClick={onParseOutline}>
              重新解析大纲
            </button>
          </div>

          {selected && (
            <div className="output-pane">
              <div className="memory-header">
                <h4>
                  第 {selected.chapter.chapterIndex} 章 · {selected.chapter.title}
                  <span className="hint" style={{ marginLeft: 8 }}>
                    目标 {selected.chapter.wordTarget} 字 · 视角{' '}
                    {selected.chapter.povCharacter || '—'}
                  </span>
                </h4>
                {!editingPlan ? (
                  <button onClick={() => setEditingPlan(true)} disabled={running}>
                    编辑章纲
                  </button>
                ) : (
                  <span className="hint">编辑模式</span>
                )}
              </div>
              {editingPlan ? (
                <ChapterPlanEditor
                  plan={selected.chapter}
                  onSave={async (patch) => {
                    await onPlanUpdated(selected.chapter.id, patch)
                    setEditingPlan(false)
                  }}
                  onCancel={() => setEditingPlan(false)}
                />
              ) : (
                <div className="chapter-card-detail">
                  <div><b>目的：</b>{selected.chapter.purpose || '—'}</div>
                  <div><b>开场抓力：</b>{selected.chapter.openingHook || '—'}</div>
                  <div><b>收束节拍：</b>{selected.chapter.endingBeat || '—'}</div>
                  {selected.chapter.involvedCharacters.length > 0 && (
                    <div><b>出场角色：</b>{selected.chapter.involvedCharacters.join('、')}</div>
                  )}
                  {selected.chapter.foreshadow.length > 0 && (
                    <div><b>本章伏笔：</b>{selected.chapter.foreshadow.join('；')}</div>
                  )}
                  {selected.chapter.callbacks.length > 0 && (
                    <div><b>回收伏笔：</b>{selected.chapter.callbacks.join('；')}</div>
                  )}
                  {selected.chapter.bannedInChapter.length > 0 && (
                    <div><b>本章禁用：</b>{selected.chapter.bannedInChapter.join('；')}</div>
                  )}
                </div>
              )}
              {drafts.length > 0 && (
                <AttemptsTimeline
                  drafts={drafts}
                  reviews={reviews}
                  selectedDraftId={viewingDraft?.id ?? null}
                  onPick={(d, r) => {
                    setViewingDraft(d)
                    setViewingReview(r)
                  }}
                />
              )}
              <div className="chapter-actions">
                <button
                  onClick={() => onRunOne(selected.chapter.chapterIndex)}
                  disabled={running || noProvider}
                >
                  跑这一章（覆盖现有尝试）
                </button>
              </div>
            </div>
          )}

          {/* Drafts list */}
          {drafts.length > 0 && (
            <div className="output-pane">
              <h4>本章尝试（最新在上）</h4>
              <ul className="history-list">
                {drafts.map((d) => {
                  const review = reviews.find((r) => r.draftId === d.id)
                  return (
                    <li
                      key={d.id}
                      className={viewingDraft?.id === d.id ? 'active' : ''}
                      onClick={() => {
                        setViewingDraft(d)
                        setViewingReview(review ?? null)
                      }}
                    >
                      <span className={`badge kind-${d.kind === 'rewrite' ? 'ai_revision' : 'ai_output'}`}>
                        {d.kind === 'rewrite' ? `重写 #${d.attempt}` : `初稿 #${d.attempt}`}
                      </span>
                      <span className="hint">draft #{d.id}</span>
                      <span className="snippet">{d.content.slice(0, 60).replace(/\n/g, ' ')}</span>
                      {review && (
                        <span
                          className={`status-pill chapter-status-${review.passed ? 'passed' : 'failing'}`}
                        >
                          {review.passed ? (review.manualOverride ? '手动通过' : '通过') : '未过'}
                        </span>
                      )}
                      <span className="hint">{d.createdAt.slice(5, 16).replace('T', ' ')}</span>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {viewingDraft && (
            <div className="output-pane">
              <div className="memory-header">
                <h4>
                  正文（draft #{viewingDraft.id} · 第 {viewingDraft.attempt} 次 ·{' '}
                  {viewingDraft.kind === 'rewrite' ? '重写' : '初稿'}）
                </h4>
                <span className="hint">{viewingDraft.content.length} 字符</span>
              </div>
              {viewingDraft.revisionInstruction && (
                <details className="rewrite-detail">
                  <summary>本次重写依据的修改方向</summary>
                  <pre className="output-view small">{viewingDraft.revisionInstruction}</pre>
                </details>
              )}
              <pre className="output-view">{viewingDraft.content}</pre>
            </div>
          )}

          {viewingReview && (
            <div className="output-pane">
              <div className="memory-header">
                <h4>
                  本稿审查报告（review #{viewingReview.id}）
                  <span
                    className={`status-pill chapter-status-${viewingReview.passed ? 'passed' : 'failing'}`}
                    style={{ marginLeft: 8 }}
                  >
                    {viewingReview.passed
                      ? viewingReview.manualOverride
                        ? '手动通过'
                        : '通过'
                      : '未过'}
                  </span>
                </h4>
                {!viewingReview.passed && (
                  <button onClick={onManualOverride}>强制标记为通过</button>
                )}
              </div>
              <div className="review-scores">
                {Object.entries(safeScores(viewingReview.scoresJson)).map(([k, v]) => (
                  <div key={k} className="score-item">
                    <span>{k}</span>
                    <span className={typeof v === 'number' && v < 7 ? 'warn-text' : 'ok-text'}>
                      {String(v)}
                    </span>
                  </div>
                ))}
              </div>
              {viewingReview.severeIssues.length > 0 && (
                <div className="severe-issues">
                  <b>严重问题：</b>
                  <ul>
                    {viewingReview.severeIssues.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
              {viewingReview.memoryUpdate && (
                <details className="rewrite-detail">
                  <summary>记忆更新建议（已自动追加到项目记忆）</summary>
                  <pre className="output-view small">{viewingReview.memoryUpdate}</pre>
                </details>
              )}
              <details className="rewrite-detail">
                <summary>原始审查响应（JSON）</summary>
                <pre className="output-view small">{viewingReview.rawResponse ?? ''}</pre>
              </details>
            </div>
          )}
        </>
      )}

      {/* Run results log */}
      {results.length > 0 && (
        <div className="output-pane">
          <h4>本次运行结果</h4>
          <ul className="run-results">
            {results.map((r, i) => (
              <li key={i} className={r.passed ? 'ok' : 'fail'}>
                <span className={`status-pill chapter-status-${r.passed ? 'passed' : 'failing'}`}>
                  {r.passed ? '✓' : '✗'}
                </span>
                {r.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Manuscript preview */}
      {manuscript && (
        <div className="output-pane">
          <div className="memory-header">
            <h4>当前已通过的全文（自动并入）</h4>
            <span className="hint">{manuscript.length} 字符</span>
          </div>
          <pre className="output-view manuscript">{manuscript}</pre>
        </div>
      )}
    </div>
  )
}

function AttemptsTimeline({
  drafts,
  reviews,
  selectedDraftId,
  onPick
}: {
  drafts: ChapterDraft[]
  reviews: ChapterReview[]
  selectedDraftId: number | null
  onPick(d: ChapterDraft, r: ChapterReview | null): void
}) {
  // drafts come back DESC; render attempts in chronological order so user reads
  // left → right as "first attempt → final attempt".
  const ordered = [...drafts].sort((a, b) => a.attempt - b.attempt)
  const cells = ordered.flatMap((d) => {
    const r = reviews.find((x) => x.draftId === d.id) ?? null
    const writeKindLabel = d.kind === 'rewrite' ? `重写#${d.attempt}` : `写#${d.attempt}`
    const writeCell = (
      <button
        key={`w-${d.id}`}
        type="button"
        className={`tl-cell tl-write ${selectedDraftId === d.id ? 'active' : ''}`}
        onClick={() => onPick(d, r)}
        title={`${d.content.length} 字 · ${d.durationMs ?? '?'}ms`}
      >
        <span className="tl-icon">✎</span>
        <span className="tl-label">{writeKindLabel}</span>
        <span className="tl-meta">{d.content.length}字</span>
      </button>
    )
    if (!r) {
      // Draft exists but review didn't run yet (mid-flight or crashed).
      const reviewCell = (
        <span key={`r-${d.id}`} className="tl-cell tl-review tl-pending">
          <span className="tl-icon">？</span>
          <span className="tl-label">审#{d.attempt}</span>
          <span className="tl-meta">无审查</span>
        </span>
      )
      return [writeCell, <span key={`a-${d.id}`} className="tl-arrow">→</span>, reviewCell]
    }
    const reviewCell = (
      <button
        key={`r-${d.id}`}
        type="button"
        className={`tl-cell tl-review ${r.passed ? 'tl-pass' : 'tl-fail'} ${selectedDraftId === d.id ? 'active' : ''}`}
        onClick={() => onPick(d, r)}
        title={r.severeIssues.join('；') || (r.passed ? '通过' : '未过')}
      >
        <span className="tl-icon">{r.passed ? '✓' : '✗'}</span>
        <span className="tl-label">审#{d.attempt}</span>
        <span className="tl-meta">
          {r.passed ? (r.manualOverride ? '手动通过' : '通过') : '未过'}
        </span>
      </button>
    )
    return [writeCell, <span key={`a-${d.id}`} className="tl-arrow">→</span>, reviewCell]
  })
  // Drop the trailing arrow if any (timeline ends on the last review).
  return (
    <div className="attempts-timeline">
      <div className="tl-title">尝试时间线（点任一格切换查看）</div>
      <div className="tl-row">{cells}</div>
      <div className="tl-legend">
        <span className="tl-cell tl-write demo">写</span>
        <span className="tl-cell tl-review tl-pass demo">审通过</span>
        <span className="tl-cell tl-review tl-fail demo">审未过</span>
        <span className="hint">每一对（写 → 审）= 一次循环；上一轮未过会驱动下一轮重写。</span>
      </div>
    </div>
  )
}

function LoopRoleConfig({
  project,
  providers
}: {
  project: Project
  providers: ProviderConfig[]
}) {
  const [writeCfg, setWriteCfg] = useState<NodeConfig | null>(null)
  const [reviewCfg, setReviewCfg] = useState<NodeConfig | null>(null)

  useEffect(() => {
    let alive = true
    void Promise.all([
      window.api.nodes.getConfig(project.id, 'chapter_write'),
      window.api.nodes.getConfig(project.id, 'chapter_review')
    ]).then(([w, r]) => {
      if (!alive) return
      setWriteCfg(w)
      setReviewCfg(r)
    })
    return () => {
      alive = false
    }
  }, [project.id])

  async function patch(
    nodeId: 'chapter_write' | 'chapter_review',
    p: Partial<NodeConfig>
  ): Promise<void> {
    const next = await window.api.nodes.setConfig(project.id, nodeId, p)
    if (nodeId === 'chapter_write') setWriteCfg(next)
    else setReviewCfg(next)
  }

  function fallbackProviderId(): number | null {
    return project.defaultProviderId
  }

  return (
    <div className="loop-role-config">
      {(['chapter_write', 'chapter_review'] as const).map((nodeId) => {
        const cfg = nodeId === 'chapter_write' ? writeCfg : reviewCfg
        const isWrite = nodeId === 'chapter_write'
        const effectiveProviderId = cfg?.providerId ?? fallbackProviderId()
        return (
          <div key={nodeId} className={`role-card role-${isWrite ? 'write' : 'review'}`}>
            <div className="role-title">
              {isWrite ? '✎ 写作' : '✓ 自检'}
              <span className="hint" style={{ marginLeft: 6 }}>
                ({nodeId})
              </span>
            </div>
            <label className="role-row">
              <span>Provider</span>
              <select
                value={effectiveProviderId == null ? '' : String(effectiveProviderId)}
                onChange={(e) =>
                  patch(nodeId, {
                    providerId: e.target.value === '' ? null : Number(e.target.value)
                  })
                }
                disabled={!cfg}
              >
                <option value="">（项目默认）</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.model}
                  </option>
                ))}
              </select>
            </label>
            <label className="role-row">
              <span>Temperature</span>
              <input
                type="number"
                step={0.1}
                min={0}
                max={2}
                value={cfg?.temperature ?? ''}
                placeholder="默认"
                onChange={(e) =>
                  patch(nodeId, {
                    temperature: e.target.value === '' ? null : Number(e.target.value)
                  })
                }
                disabled={!cfg}
              />
            </label>
            <label className="role-row">
              <span>MaxTokens</span>
              <input
                type="number"
                min={1}
                max={200000}
                value={cfg?.maxTokens ?? ''}
                placeholder="默认"
                onChange={(e) =>
                  patch(nodeId, {
                    maxTokens: e.target.value === '' ? null : Number(e.target.value)
                  })
                }
                disabled={!cfg}
              />
            </label>
          </div>
        )
      })}
    </div>
  )
}

function ChapterPlanEditor({
  plan,
  onSave,
  onCancel
}: {
  plan: ChapterPlan
  onSave(patch: Partial<ChapterPlan>): Promise<void>
  onCancel(): void
}) {
  const [title, setTitle] = useState(plan.title)
  const [wordTarget, setWordTarget] = useState(plan.wordTarget)
  const [purpose, setPurpose] = useState(plan.purpose)
  const [povCharacter, setPovCharacter] = useState(plan.povCharacter)
  const [openingHook, setOpeningHook] = useState(plan.openingHook)
  const [endingBeat, setEndingBeat] = useState(plan.endingBeat)
  const [involved, setInvolved] = useState(plan.involvedCharacters.join('，'))
  const [foreshadow, setForeshadow] = useState(plan.foreshadow.join('；'))
  const [callbacks, setCallbacks] = useState(plan.callbacks.join('；'))
  const [banned, setBanned] = useState(plan.bannedInChapter.join('；'))
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  function splitArr(s: string, seps: RegExp): string[] {
    return s
      .split(seps)
      .map((x) => x.trim())
      .filter((x) => x.length > 0)
  }

  async function doSave(): Promise<void> {
    setSaving(true)
    setErr(null)
    try {
      await onSave({
        title: title.trim() || plan.title,
        wordTarget: Math.max(100, Math.min(50000, Number(wordTarget) || plan.wordTarget)),
        purpose: purpose.trim(),
        povCharacter: povCharacter.trim(),
        openingHook: openingHook.trim(),
        endingBeat: endingBeat.trim(),
        involvedCharacters: splitArr(involved, /[，,、\n]/),
        foreshadow: splitArr(foreshadow, /[；;\n]/),
        callbacks: splitArr(callbacks, /[；;\n]/),
        bannedInChapter: splitArr(banned, /[；;\n]/)
      })
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="chapter-plan-editor">
      {err && <div className="error">{err}</div>}
      <div className="plan-row">
        <label>
          <span>章名</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          <span>字数目标</span>
          <input
            type="number"
            min={100}
            max={50000}
            value={wordTarget}
            onChange={(e) => setWordTarget(Number(e.target.value))}
          />
        </label>
        <label>
          <span>POV 视角</span>
          <input value={povCharacter} onChange={(e) => setPovCharacter(e.target.value)} />
        </label>
      </div>
      <label>
        <span>本章目的</span>
        <textarea rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
      </label>
      <label>
        <span>开场抓力</span>
        <textarea rows={2} value={openingHook} onChange={(e) => setOpeningHook(e.target.value)} />
      </label>
      <label>
        <span>收束节拍</span>
        <textarea rows={2} value={endingBeat} onChange={(e) => setEndingBeat(e.target.value)} />
      </label>
      <label>
        <span>出场角色（逗号分隔）</span>
        <input value={involved} onChange={(e) => setInvolved(e.target.value)} />
      </label>
      <label>
        <span>本章伏笔（分号分隔）</span>
        <textarea rows={2} value={foreshadow} onChange={(e) => setForeshadow(e.target.value)} />
      </label>
      <label>
        <span>回收伏笔（分号分隔）</span>
        <textarea rows={2} value={callbacks} onChange={(e) => setCallbacks(e.target.value)} />
      </label>
      <label>
        <span>本章禁用元素（分号分隔）</span>
        <textarea rows={2} value={banned} onChange={(e) => setBanned(e.target.value)} />
      </label>
      <div className="plan-actions">
        <button className="primary" onClick={doSave} disabled={saving}>
          {saving ? '保存中…' : '保存修改'}
        </button>
        <button onClick={onCancel} disabled={saving}>
          取消
        </button>
      </div>
    </div>
  )
}

function safeScores(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json)
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case 'write_start': return '开始写正文'
    case 'write_done': return '正文完成'
    case 'review_start': return '开始自检'
    case 'review_done': return '自检完成'
    case 'passed': return '✓ 通过'
    case 'failed': return '✗ 终止：达到最大重写次数'
    case 'rewrite_planned': return '→ 计划重写'
    case 'aborted': return '⊘ 已取消'
    default: return phase
  }
}
