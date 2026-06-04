import { ipcMain, dialog, BrowserWindow } from 'electron'
import { writeFile } from 'fs/promises'
import { z } from 'zod'
import type Database from 'better-sqlite3'
import { getDb } from '../db'
import { decryptString } from '../crypto'
import { chatCompletion, chatCompletionStream } from '../ai/client'
import { CH_CHAPTER_PROGRESS, emit, makeChunkCoalescer, type ChapterProgressEvent } from '../events'
import { cancel, makeKey, register, release } from '../cancel'
import {
  OutlineJsonSchema,
  extractJson,
  parseReviewResponse,
  renderTemplate
} from '../parsing'
import { getNodeDef } from '@shared/nodes'
import type {
  ChapterDraft,
  ChapterLoopOptions,
  ChapterLoopResult,
  ChapterPlan,
  ChapterReview,
  ChapterStatus
} from '@shared/types'

// ============================================================================
// DB row types
// ============================================================================

interface ChapterPlanRow {
  id: number
  project_id: number
  chapter_index: number
  title: string
  word_target: number
  purpose: string
  pov_character: string
  opening_hook: string
  ending_beat: string
  involved_characters: string
  foreshadow: string
  callbacks: string
  banned_in_chapter: string
}

interface ChapterDraftRow {
  id: number
  project_id: number
  chapter_index: number
  attempt: number
  kind: 'initial' | 'rewrite'
  content: string
  revision_instruction: string | null
  duration_ms: number | null
  created_at: string
}

interface ChapterReviewRow {
  id: number
  project_id: number
  chapter_index: number
  attempt: number
  draft_id: number
  scores_json: string
  severe_issues: string
  memory_update: string | null
  passed: number
  manual_override: number
  raw_response: string | null
  created_at: string
}

interface ProjectRow {
  id: number
  name: string
  user_idea: string
  target_word_count: number
  global_rules: string
  default_provider_id: number | null
}

interface ProviderRow {
  id: number
  base_url: string
  model: string
  api_key_enc: Buffer | null
}

interface NodeConfigRow {
  project_id: number
  node_id: string
  provider_id: number | null
  temperature: number | null
  max_tokens: number | null
  top_p: number | null
}

interface ArtifactRow {
  id: number
  project_id: number
  node_id: string
  content: string
}

// ============================================================================
// Row → DTO mappers
// ============================================================================

/**
 * Strip any of the given API keys from an error message so they don't leak
 * back to the renderer / progress log. Keys come from the loop context.
 */
function redactKeys(err: unknown, ...keys: string[]): Error {
  const msg = err instanceof Error ? err.message : String(err)
  let out = msg
  for (const k of keys) {
    if (k) out = out.split(k).join('***')
  }
  const e = new Error(out)
  if (err instanceof Error && err.name) e.name = err.name
  return e
}

function jsonArray(s: string): string[] {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}

function rowToPlan(r: ChapterPlanRow): ChapterPlan {
  return {
    id: r.id,
    projectId: r.project_id,
    chapterIndex: r.chapter_index,
    title: r.title,
    wordTarget: r.word_target,
    purpose: r.purpose,
    povCharacter: r.pov_character,
    openingHook: r.opening_hook,
    endingBeat: r.ending_beat,
    involvedCharacters: jsonArray(r.involved_characters),
    foreshadow: jsonArray(r.foreshadow),
    callbacks: jsonArray(r.callbacks),
    bannedInChapter: jsonArray(r.banned_in_chapter)
  }
}

function rowToDraft(r: ChapterDraftRow): ChapterDraft {
  return {
    id: r.id,
    projectId: r.project_id,
    chapterIndex: r.chapter_index,
    attempt: r.attempt,
    kind: r.kind,
    content: r.content,
    revisionInstruction: r.revision_instruction,
    durationMs: r.duration_ms,
    createdAt: r.created_at
  }
}

function rowToReview(r: ChapterReviewRow): ChapterReview {
  return {
    id: r.id,
    projectId: r.project_id,
    chapterIndex: r.chapter_index,
    attempt: r.attempt,
    draftId: r.draft_id,
    scoresJson: r.scores_json,
    severeIssues: jsonArray(r.severe_issues),
    memoryUpdate: r.memory_update,
    passed: !!r.passed,
    manualOverride: !!r.manual_override,
    rawResponse: r.raw_response,
    createdAt: r.created_at
  }
}

// ============================================================================
// Outline parsing
// ============================================================================
//
// The schema and JSON-extractor live in ../parsing so they can be unit-tested
// without dragging in the rest of this module's electron / db imports.

/**
 * Last-ditch fallback: if the user-confirmed outline content can't be parsed as
 * strict OutlineJsonSchema JSON, ask the model to coerce it. We reuse whichever
 * provider the project has configured (full_outline node or project default).
 *
 * Returns the parsed object on success, or null on any failure (caller will
 * surface the original parse error).
 */
async function coerceOutlineWithLlm(
  db: Database.Database,
  projectId: number,
  rawContent: string
): Promise<unknown | null> {
  try {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
      | ProjectRow
      | undefined
    if (!project) return null
    const cfg = getNodeConfig(db, projectId, 'full_outline')
    let provider: ProviderRow
    try {
      provider = getProviderForNode(db, project, cfg)
    } catch {
      return null
    }
    const apiKey = decryptString(provider.api_key_enc)
    if (!apiKey) return null
    const sys =
      '你是 JSON 修复器。把用户给你的内容重排成严格 JSON：' +
      '{"chapters":[{"index":1,"title":"...","wordTarget":1500,"purpose":"","povCharacter":"",' +
      '"openingHook":"","endingBeat":"","involvedCharacters":[],"foreshadow":[],"callbacks":[],' +
      '"bannedInChapter":[]}, ...]} 。' +
      '只输出 JSON 本身，不要 markdown 代码块、不要解释、不要多余文字。' +
      'index 必须是正整数；缺失字段用合理空值填充。'
    const res = await chatCompletion({
      baseUrl: provider.base_url,
      apiKey,
      model: provider.model,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: rawContent }
      ],
      temperature: 0,
      // Cap so a misbehaving provider can't run away on the JSON-coercion call.
      // Real outlines for our use case are well under this.
      maxTokens: 16000
    })
    return extractJson(res.content)
  } catch {
    return null
  }
}

async function parseOutlineToPlans(
  db: Database.Database,
  projectId: number
): Promise<ChapterPlanRow[]> {
  const artifact = db
    .prepare(
      `SELECT * FROM artifacts
         WHERE project_id = ? AND node_id = 'full_outline' AND kind = 'confirmed'
         ORDER BY id DESC LIMIT 1`
    )
    .get(projectId) as ArtifactRow | undefined
  if (!artifact)
    throw new Error('请先完成并确认「全方位统筹大纲」节点（第 10 步）再解析章节')

  // Try direct extraction first.
  let parsed: unknown
  let directError: string | null = null
  try {
    parsed = extractJson(artifact.content)
  } catch (e) {
    directError = (e as Error).message
  }
  let validated = parsed != null ? OutlineJsonSchema.safeParse(parsed) : null

  // Fallback: ask a model to coerce the artifact into strict JSON.
  if (!validated || !validated.success) {
    const coerced = await coerceOutlineWithLlm(db, projectId, artifact.content)
    if (coerced != null) {
      const second = OutlineJsonSchema.safeParse(coerced)
      if (second.success) validated = second
    }
  }
  if (!validated || !validated.success) {
    const detail =
      directError ?? validated?.error?.errors?.[0]?.message ?? '结构与 OutlineJsonSchema 不匹配'
    throw new Error(
      `大纲解析失败：${detail}。请打开第 10 步「全方位统筹大纲」节点，确认 AI 输出是严格的 JSON（不要包 markdown 代码块、不要任何说明文字），然后重新确认。`
    )
  }

  const replace = db.transaction(() => {
    db.prepare('DELETE FROM chapter_plans WHERE project_id = ?').run(projectId)
    const insert = db.prepare(
      `INSERT INTO chapter_plans
         (project_id, chapter_index, title, word_target, purpose, pov_character,
          opening_hook, ending_beat, involved_characters, foreshadow, callbacks,
          banned_in_chapter)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const c of validated.data.chapters) {
      insert.run(
        projectId,
        c.index,
        c.title,
        c.wordTarget,
        c.purpose,
        c.povCharacter,
        c.openingHook,
        c.endingBeat,
        JSON.stringify(c.involvedCharacters),
        JSON.stringify(c.foreshadow),
        JSON.stringify(c.callbacks),
        JSON.stringify(c.bannedInChapter)
      )
    }
  })
  replace()

  return db
    .prepare('SELECT * FROM chapter_plans WHERE project_id = ? ORDER BY chapter_index ASC')
    .all(projectId) as ChapterPlanRow[]
}

// ============================================================================
// Chapter status & next-chapter selection
// ============================================================================

function listPlans(db: Database.Database, projectId: number): ChapterPlanRow[] {
  return db
    .prepare('SELECT * FROM chapter_plans WHERE project_id = ? ORDER BY chapter_index ASC')
    .all(projectId) as ChapterPlanRow[]
}

function getLatestDraft(
  db: Database.Database,
  projectId: number,
  chapterIndex: number
): ChapterDraftRow | undefined {
  return db
    .prepare(
      `SELECT * FROM chapter_drafts
         WHERE project_id = ? AND chapter_index = ?
         ORDER BY attempt DESC LIMIT 1`
    )
    .get(projectId, chapterIndex) as ChapterDraftRow | undefined
}

/**
 * Resolve the "latest draft" + "latest review" for every chapter in one shot.
 * The old per-chapter helpers ran 2 queries per plan (N+1); for a 50-chapter
 * book that's 100+ statements every time the panel loads. Now: 3 statements
 * regardless of chapter count.
 */
function loadLatestAttemptsByChapter(
  db: Database.Database,
  projectId: number
): {
  drafts: Map<number, { id: number; attempt: number }>
  reviews: Map<number, { id: number; passed: number; manual_override: number }>
} {
  const draftRows = db
    .prepare(
      `SELECT chapter_index, id, attempt FROM chapter_drafts d1
         WHERE project_id = ?
           AND attempt = (
             SELECT MAX(attempt) FROM chapter_drafts d2
               WHERE d2.project_id = d1.project_id AND d2.chapter_index = d1.chapter_index
           )`
    )
    .all(projectId) as Array<{ chapter_index: number; id: number; attempt: number }>
  const reviewRows = db
    .prepare(
      `SELECT chapter_index, id, passed, manual_override FROM chapter_reviews r1
         WHERE project_id = ?
           AND attempt = (
             SELECT MAX(attempt) FROM chapter_reviews r2
               WHERE r2.project_id = r1.project_id AND r2.chapter_index = r1.chapter_index
           )`
    )
    .all(projectId) as Array<{
    chapter_index: number
    id: number
    passed: number
    manual_override: number
  }>
  const drafts = new Map<number, { id: number; attempt: number }>()
  for (const r of draftRows) drafts.set(r.chapter_index, { id: r.id, attempt: r.attempt })
  const reviews = new Map<
    number,
    { id: number; passed: number; manual_override: number }
  >()
  for (const r of reviewRows)
    reviews.set(r.chapter_index, {
      id: r.id,
      passed: r.passed,
      manual_override: r.manual_override
    })
  return { drafts, reviews }
}

function buildStatusList(db: Database.Database, projectId: number): ChapterStatus[] {
  const plans = listPlans(db, projectId)
  const { drafts, reviews } = loadLatestAttemptsByChapter(db, projectId)
  return plans.map((p) => {
    const draft = drafts.get(p.chapter_index)
    const review = reviews.get(p.chapter_index)
    return {
      chapter: rowToPlan(p),
      attempts: draft?.attempt ?? 0,
      passed: !!review?.passed,
      passedManually: !!review?.manual_override && !!review?.passed,
      latestDraftId: draft?.id ?? null,
      latestReviewId: review?.id ?? null
    }
  })
}

function pickNextChapterIndex(db: Database.Database, projectId: number): number | null {
  const plans = listPlans(db, projectId)
  if (plans.length === 0) return null
  const { reviews } = loadLatestAttemptsByChapter(db, projectId)
  for (const p of plans) {
    const review = reviews.get(p.chapter_index)
    if (!review || !review.passed) return p.chapter_index
  }
  return null
}

// ============================================================================
// Provider / config / context utilities
// ============================================================================

function getCurrentPromptText(
  db: Database.Database,
  projectId: number,
  nodeId: string
): string {
  const row = db
    .prepare(
      `SELECT template FROM prompt_versions
         WHERE project_id = ? AND node_id = ? AND is_current = 1 LIMIT 1`
    )
    .get(projectId, nodeId) as { template: string } | undefined
  if (row) return row.template
  const def = getNodeDef(nodeId)
  if (!def) throw new Error(`Unknown node ${nodeId}`)
  return def.defaultPrompt
}

function getNodeConfig(
  db: Database.Database,
  projectId: number,
  nodeId: string
): NodeConfigRow {
  const cfg = db
    .prepare('SELECT * FROM node_configs WHERE project_id = ? AND node_id = ?')
    .get(projectId, nodeId) as NodeConfigRow | undefined
  return (
    cfg ?? {
      project_id: projectId,
      node_id: nodeId,
      provider_id: null,
      temperature: null,
      max_tokens: null,
      top_p: null
    }
  )
}

function getProviderForNode(
  db: Database.Database,
  project: ProjectRow,
  cfg: NodeConfigRow
): ProviderRow {
  const providerId = cfg.provider_id ?? project.default_provider_id ?? null
  if (providerId == null)
    throw new Error('未配置 Provider：请在「设置」里先建一个，并在节点配置或项目里设为默认')
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
    | ProviderRow
    | undefined
  if (!row) throw new Error(`Provider ${providerId} 不存在（可能已被删除）`)
  return row
}

function getConfirmedDep(
  db: Database.Database,
  projectId: number,
  depNodeId: string
): string {
  const row = db
    .prepare(
      `SELECT content FROM artifacts
         WHERE project_id = ? AND node_id = ? AND kind = 'confirmed'
         ORDER BY id DESC LIMIT 1`
    )
    .get(projectId, depNodeId) as { content: string } | undefined
  return row?.content ?? ''
}

function getProjectMemory(db: Database.Database, projectId: number): string {
  const row = db
    .prepare('SELECT content FROM project_memories WHERE project_id = ?')
    .get(projectId) as { content: string } | undefined
  return row?.content ?? ''
}

function getPreviousChapterEnding(
  db: Database.Database,
  projectId: number,
  chapterIndex: number,
  charLimit = 600
): string {
  if (chapterIndex <= 1) return ''
  // Latest passed draft of the previous chapter, fallback to latest draft.
  const passed = db
    .prepare(
      `SELECT d.content FROM chapter_drafts d
         JOIN chapter_reviews r ON r.draft_id = d.id
         WHERE d.project_id = ? AND d.chapter_index = ? AND r.passed = 1
         ORDER BY d.attempt DESC LIMIT 1`
    )
    .get(projectId, chapterIndex - 1) as { content: string } | undefined
  const fallback = getLatestDraft(db, projectId, chapterIndex - 1)
  const text = passed?.content ?? fallback?.content ?? ''
  if (text.length <= charLimit) return text
  return '…' + text.slice(text.length - charLimit)
}

/**
 * Fetch compressed summaries (the `memoryUpdate` field stored in passed reviews)
 * for the N chapters immediately preceding `chapterIndex`. Each summary is wrapped
 * with a "## 第 X 章 Title" heading so the model can disambiguate them.
 *
 * Why memoryUpdate instead of re-summarising? It's produced at the moment of pass
 * judgment by the review prompt, lives in the same DB row as the score, and
 * doesn't cost an extra LLM call per chapter.
 */
function getPreviousChaptersSummary(
  db: Database.Database,
  projectId: number,
  chapterIndex: number,
  windowSize = 3
): string {
  if (chapterIndex <= 1) return ''
  const startIdx = Math.max(1, chapterIndex - windowSize)
  const rows = db
    .prepare(
      `SELECT r.chapter_index AS idx, r.memory_update AS mem, p.title AS title
         FROM chapter_reviews r
         JOIN chapter_plans p
           ON p.project_id = r.project_id AND p.chapter_index = r.chapter_index
         WHERE r.project_id = ?
           AND r.chapter_index >= ? AND r.chapter_index < ?
           AND r.passed = 1
         GROUP BY r.chapter_index
         HAVING r.id = MAX(r.id)
         ORDER BY r.chapter_index ASC`
    )
    .all(projectId, startIdx, chapterIndex) as Array<{
    idx: number
    mem: string | null
    title: string
  }>
  if (rows.length === 0) return ''
  return rows
    .map((r) => {
      const body = (r.mem ?? '').trim()
      const heading = `## 第 ${r.idx} 章 ${r.title}`
      return body ? `${heading}\n${body}` : `${heading}\n（该章 review 没有产出 memoryUpdate）`
    })
    .join('\n\n')
}

function buildChapterVars(
  db: Database.Database,
  project: ProjectRow,
  plan: ChapterPlanRow,
  totalChapters: number,
  options: { chapterContent?: string; revisionInstruction?: string } = {}
): Record<string, string> {
  return {
    userIdea: project.user_idea,
    globalRules: project.global_rules,
    targetWordCount: String(project.target_word_count),
    projectMemory: getProjectMemory(db, project.id),
    'deps.detailed_chars': getConfirmedDep(db, project.id, 'detailed_chars'),
    'deps.full_outline': getConfirmedDep(db, project.id, 'full_outline'),
    'deps.research_qa': getConfirmedDep(db, project.id, 'research_qa'),
    chapterIndex: String(plan.chapter_index),
    totalChapters: String(totalChapters),
    chapterTitle: plan.title,
    chapterWordTarget: String(plan.word_target),
    povCharacter: plan.pov_character,
    chapterPurpose: plan.purpose,
    openingHook: plan.opening_hook,
    endingBeat: plan.ending_beat,
    involvedCharacters: jsonArray(plan.involved_characters).join('、'),
    foreshadow: jsonArray(plan.foreshadow).join('；'),
    callbacks: jsonArray(plan.callbacks).join('；'),
    bannedInChapter: jsonArray(plan.banned_in_chapter).join('；'),
    previousChapterEnding: getPreviousChapterEnding(db, project.id, plan.chapter_index),
    previousChaptersSummary: getPreviousChaptersSummary(db, project.id, plan.chapter_index, 3),
    chapterContent: options.chapterContent ?? '',
    revisionInstruction: options.revisionInstruction
      ? `\n【本次重写必须遵循的修改方向】\n${options.revisionInstruction}`
      : ''
  }
}

// ============================================================================
// One chapter loop iteration
// ============================================================================

interface LoopContext {
  db: Database.Database
  project: ProjectRow
  totalChapters: number
  writeProvider: ProviderRow
  writeApiKey: string
  writeCfg: NodeConfigRow
  writeTemplate: string
  reviewProvider: ProviderRow
  reviewApiKey: string
  reviewCfg: NodeConfigRow
  reviewTemplate: string
}

function buildLoopContext(db: Database.Database, projectId: number): LoopContext {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
    | ProjectRow
    | undefined
  if (!project) throw new Error(`Project ${projectId} not found`)

  const totalChapters = listPlans(db, projectId).length

  const writeCfg = getNodeConfig(db, projectId, 'chapter_write')
  const writeProvider = getProviderForNode(db, project, writeCfg)
  const writeApiKey = decryptString(writeProvider.api_key_enc)
  if (!writeApiKey) throw new Error('正文写作 Provider 的 API Key 解密失败')

  const reviewCfg = getNodeConfig(db, projectId, 'chapter_review')
  const reviewProvider = getProviderForNode(db, project, reviewCfg)
  const reviewApiKey = decryptString(reviewProvider.api_key_enc)
  if (!reviewApiKey) throw new Error('章节审查 Provider 的 API Key 解密失败')

  return {
    db,
    project,
    totalChapters,
    writeProvider,
    writeApiKey,
    writeCfg,
    writeTemplate: getCurrentPromptText(db, projectId, 'chapter_write'),
    reviewProvider,
    reviewApiKey,
    reviewCfg,
    reviewTemplate: getCurrentPromptText(db, projectId, 'chapter_review')
  }
}

async function runOneChapterLoop(
  ctx: LoopContext,
  plan: ChapterPlanRow,
  maxAttempts: number,
  signal: AbortSignal
): Promise<ChapterLoopResult> {
  const { db, project, totalChapters } = ctx

  const startAttempt = (getLatestDraft(db, project.id, plan.chapter_index)?.attempt ?? 0) + 1

  let lastDraftId: number | null = null
  let lastReviewId: number | null = null
  let revisionInstruction: string | undefined
  let lastFocus = ''

  const chIdx = plan.chapter_index
  const emitProgress = (e: Omit<ChapterProgressEvent, 'projectId' | 'chapterIndex'>) =>
    emit(CH_CHAPTER_PROGRESS, {
      projectId: project.id,
      chapterIndex: chIdx,
      ...e
    } satisfies ChapterProgressEvent)

  for (let attempt = startAttempt; attempt < startAttempt + maxAttempts; attempt++) {
    if (signal.aborted) {
      emitProgress({ attempt, phase: 'aborted', message: '已取消' })
      return {
        chapterIndex: chIdx,
        attemptsUsed: attempt - startAttempt,
        passed: false,
        reason: 'max_attempts',
        latestDraftId: lastDraftId,
        latestReviewId: lastReviewId,
        message: `第 ${chIdx} 章在第 ${attempt} 次尝试前被取消`
      }
    }
    // ---- Write ----
    const writeVars = buildChapterVars(db, project, plan, totalChapters, {
      revisionInstruction
    })
    const writePrompt = renderTemplate(ctx.writeTemplate, writeVars)
    const writeStart = Date.now()
    emitProgress({ attempt, phase: 'write_start' })
    const writeBatch = makeChunkCoalescer((text) =>
      emitProgress({ attempt, phase: 'write_chunk', chunk: text })
    )
    let writeRes
    try {
      writeRes = await chatCompletionStream({
        baseUrl: ctx.writeProvider.base_url,
        apiKey: ctx.writeApiKey,
        model: ctx.writeProvider.model,
        messages: [{ role: 'user', content: writePrompt }],
        temperature: ctx.writeCfg.temperature ?? undefined,
        maxTokens: ctx.writeCfg.max_tokens ?? undefined,
        topP: ctx.writeCfg.top_p ?? undefined,
        signal,
        onChunk: writeBatch.push
      })
    } catch (err) {
      writeBatch.flush()
      throw redactKeys(err, ctx.writeApiKey, ctx.reviewApiKey)
    }
    writeBatch.flush()
    const writeMs = Date.now() - writeStart
    const draftKind = revisionInstruction ? 'rewrite' : 'initial'
    const draftId = Number(
      db
        .prepare(
          `INSERT INTO chapter_drafts
             (project_id, chapter_index, attempt, kind, content, revision_instruction, duration_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          project.id,
          plan.chapter_index,
          attempt,
          draftKind,
          writeRes.content,
          revisionInstruction ?? null,
          writeMs
        ).lastInsertRowid
    )
    lastDraftId = draftId
    emitProgress({
      attempt,
      phase: 'write_done',
      message: `初稿/重写完成（${writeRes.content.length} 字符 · ${writeMs}ms）`
    })

    // ---- Review ----
    const reviewVars = buildChapterVars(db, project, plan, totalChapters, {
      chapterContent: writeRes.content
    })
    const reviewPrompt = renderTemplate(ctx.reviewTemplate, reviewVars)
    emitProgress({ attempt, phase: 'review_start' })
    const reviewBatch = makeChunkCoalescer((text) =>
      emitProgress({ attempt, phase: 'review_chunk', chunk: text })
    )
    let reviewRes
    try {
      reviewRes = await chatCompletionStream({
        baseUrl: ctx.reviewProvider.base_url,
        apiKey: ctx.reviewApiKey,
        model: ctx.reviewProvider.model,
        messages: [{ role: 'user', content: reviewPrompt }],
        temperature: ctx.reviewCfg.temperature ?? 0.2,
        maxTokens: ctx.reviewCfg.max_tokens ?? undefined,
        topP: ctx.reviewCfg.top_p ?? undefined,
        signal,
        onChunk: reviewBatch.push
      })
    } catch (err) {
      reviewBatch.flush()
      throw redactKeys(err, ctx.writeApiKey, ctx.reviewApiKey)
    }
    reviewBatch.flush()
    const parsed = parseReviewResponse(reviewRes.content)
    const reviewId = Number(
      db
        .prepare(
          `INSERT INTO chapter_reviews
             (project_id, chapter_index, attempt, draft_id, scores_json, severe_issues,
              memory_update, passed, raw_response)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          project.id,
          plan.chapter_index,
          attempt,
          draftId,
          JSON.stringify(parsed.review.scores),
          JSON.stringify(parsed.review.severeIssues),
          parsed.review.memoryUpdate,
          parsed.review.passed ? 1 : 0,
          reviewRes.content
        ).lastInsertRowid
    )
    lastReviewId = reviewId
    emitProgress({
      attempt,
      phase: 'review_done',
      passed: parsed.review.passed,
      message: parsed.review.passed
        ? '自检通过'
        : `自检未过：${parsed.review.severeIssues.join('；') || '(无具体严重问题)'}`
    })

    if (parsed.review.passed) {
      // Update project memory with the review's memoryUpdate (append).
      if (parsed.review.memoryUpdate.trim()) {
        const prev = getProjectMemory(db, project.id)
        const next = prev
          ? `${prev}\n\n## 第 ${plan.chapter_index} 章\n${parsed.review.memoryUpdate.trim()}`
          : `## 第 ${plan.chapter_index} 章\n${parsed.review.memoryUpdate.trim()}`
        db.prepare(
          `INSERT INTO project_memories (project_id, content, updated_at)
             VALUES (?, ?, datetime('now'))
           ON CONFLICT(project_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
        ).run(project.id, next)
      }
      emitProgress({
        attempt,
        phase: 'passed',
        message: `第 ${chIdx} 章在第 ${attempt} 次尝试通过 ✓`
      })
      return {
        chapterIndex: plan.chapter_index,
        attemptsUsed: attempt - startAttempt + 1,
        passed: true,
        reason: 'passed',
        latestDraftId: draftId,
        latestReviewId: reviewId,
        message: `第 ${plan.chapter_index} 章已通过（第 ${attempt} 次尝试）`
      }
    }

    // Not passed: prepare revisionInstruction for next attempt
    lastFocus = parsed.review.rewriteFocus || parsed.review.severeIssues.join('；') || '请改进上一稿'
    revisionInstruction =
      `上一稿未通过自检，原因：${parsed.review.severeIssues.join('；') || '(无具体严重问题)'}\n` +
      `重写优先方向：${lastFocus}`
    emitProgress({
      attempt,
      phase: 'rewrite_planned',
      message: `准备第 ${attempt + 1} 次重写：${lastFocus}`
    })
  }

  emitProgress({
    attempt: startAttempt + maxAttempts - 1,
    phase: 'failed',
    message: `${maxAttempts} 次未过，等待人工处置`
  })
  return {
    chapterIndex: plan.chapter_index,
    attemptsUsed: maxAttempts,
    passed: false,
    reason: 'max_attempts',
    latestDraftId: lastDraftId,
    latestReviewId: lastReviewId,
    message: `第 ${plan.chapter_index} 章在 ${maxAttempts} 次尝试后仍未通过。最近一次重写方向：${lastFocus}`
  }
}

// ============================================================================
// Manuscript assembly
// ============================================================================

function getManuscript(db: Database.Database, projectId: number): string {
  const plans = listPlans(db, projectId)
  const parts: string[] = []
  for (const p of plans) {
    const passedDraft = db
      .prepare(
        `SELECT d.content FROM chapter_drafts d
           JOIN chapter_reviews r ON r.draft_id = d.id
           WHERE d.project_id = ? AND d.chapter_index = ? AND r.passed = 1
           ORDER BY d.attempt DESC LIMIT 1`
      )
      .get(projectId, p.chapter_index) as { content: string } | undefined
    if (passedDraft) parts.push(passedDraft.content.trim())
  }
  return parts.join('\n\n---\n\n')
}

// ============================================================================
// IPC handlers
// ============================================================================

const RunOptionsSchema = z
  .object({
    maxAttempts: z.number().int().min(1).max(6).optional(),
    chapterIndex: z.number().int().positive().optional()
  })
  .optional()

export function registerChapterHandlers(): void {
  ipcMain.handle(
    'chapters:parseFromOutline',
    async (_e, projectId: number): Promise<ChapterPlan[]> => {
      const rows = await parseOutlineToPlans(getDb(), projectId)
      return rows.map(rowToPlan)
    }
  )

  ipcMain.handle('chapters:list', (_e, projectId: number): ChapterStatus[] => {
    return buildStatusList(getDb(), projectId)
  })

  ipcMain.handle(
    'chapters:listDrafts',
    (_e, projectId: number, chapterIndex: number): ChapterDraft[] => {
      const rows = getDb()
        .prepare(
          `SELECT * FROM chapter_drafts
             WHERE project_id = ? AND chapter_index = ?
             ORDER BY attempt DESC`
        )
        .all(projectId, chapterIndex) as ChapterDraftRow[]
      return rows.map(rowToDraft)
    }
  )

  ipcMain.handle(
    'chapters:listReviews',
    (_e, projectId: number, chapterIndex: number): ChapterReview[] => {
      const rows = getDb()
        .prepare(
          `SELECT * FROM chapter_reviews
             WHERE project_id = ? AND chapter_index = ?
             ORDER BY attempt DESC`
        )
        .all(projectId, chapterIndex) as ChapterReviewRow[]
      return rows.map(rowToReview)
    }
  )

  ipcMain.handle(
    'chapters:runOne',
    async (_e, projectId: number, raw: unknown): Promise<ChapterLoopResult> => {
      const opts = (RunOptionsSchema.parse(raw) ?? {}) as ChapterLoopOptions
      const maxAttempts = opts.maxAttempts ?? 3

      const db = getDb()
      const plans = listPlans(db, projectId)
      if (plans.length === 0) {
        return {
          chapterIndex: null,
          attemptsUsed: 0,
          passed: false,
          reason: 'no_chapters',
          latestDraftId: null,
          latestReviewId: null,
          message: '还没有章节计划。请先在第 10 步「全方位统筹大纲」生成 JSON 并确认，然后点「解析章纲」。'
        }
      }

      let plan: ChapterPlanRow | undefined
      if (opts.chapterIndex != null) {
        plan = plans.find((p) => p.chapter_index === opts.chapterIndex)
        if (!plan) throw new Error(`第 ${opts.chapterIndex} 章不存在`)
      } else {
        const next = pickNextChapterIndex(db, projectId)
        if (next == null) {
          return {
            chapterIndex: null,
            attemptsUsed: 0,
            passed: true,
            reason: 'all_done',
            latestDraftId: null,
            latestReviewId: null,
            message: '全部章节已通过 ✓'
          }
        }
        plan = plans.find((p) => p.chapter_index === next)!
      }

      const ctx = buildLoopContext(db, projectId)
      const cancelKey = makeKey('chapter', projectId, 'one')
      const ctrl = register(cancelKey)
      try {
        return await runOneChapterLoop(ctx, plan, maxAttempts, ctrl.signal)
      } finally {
        release(cancelKey, ctrl)
      }
    }
  )

  ipcMain.handle(
    'chapters:runAll',
    async (_e, projectId: number, raw: unknown): Promise<ChapterLoopResult[]> => {
      const opts = (RunOptionsSchema.parse(raw) ?? {}) as ChapterLoopOptions
      const maxAttempts = opts.maxAttempts ?? 3

      const db = getDb()
      const plans = listPlans(db, projectId)
      if (plans.length === 0) {
        return [
          {
            chapterIndex: null,
            attemptsUsed: 0,
            passed: false,
            reason: 'no_chapters',
            latestDraftId: null,
            latestReviewId: null,
            message: '没有章节计划'
          }
        ]
      }

      const ctx = buildLoopContext(db, projectId)
      const cancelKey = makeKey('chapter', projectId, 'all')
      const ctrl = register(cancelKey)
      const results: ChapterLoopResult[] = []
      try {
        while (true) {
          if (ctrl.signal.aborted) break
          const next = pickNextChapterIndex(db, projectId)
          if (next == null) break
          const plan = plans.find((p) => p.chapter_index === next)
          if (!plan) break
          const r = await runOneChapterLoop(ctx, plan, maxAttempts, ctrl.signal)
          results.push(r)
          // Halt the auto-run if a chapter exhausted attempts; user must review.
          if (!r.passed) break
        }
        return results
      } finally {
        release(cancelKey, ctrl)
      }
    }
  )

  ipcMain.handle('chapters:cancelRun', (_e, projectId: number): boolean => {
    const a = cancel(makeKey('chapter', projectId, 'one'))
    const b = cancel(makeKey('chapter', projectId, 'all'))
    return a || b
  })

  ipcMain.handle(
    'chapters:exportManuscript',
    async (
      _e,
      projectId: number,
      format: 'txt' | 'md',
      filename?: string
    ): Promise<{ path: string | null }> => {
      const db = getDb()
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
        | ProjectRow
        | undefined
      if (!project) throw new Error(`Project ${projectId} not found`)

      const plans = listPlans(db, projectId)
      const blocks: string[] = []
      if (format === 'md') {
        blocks.push(`# ${project.name}\n`)
      } else {
        blocks.push(`${project.name}\n`)
      }
      for (const p of plans) {
        const passedDraft = db
          .prepare(
            `SELECT d.content FROM chapter_drafts d
               JOIN chapter_reviews r ON r.draft_id = d.id
               WHERE d.project_id = ? AND d.chapter_index = ? AND r.passed = 1
               ORDER BY d.attempt DESC LIMIT 1`
          )
          .get(projectId, p.chapter_index) as { content: string } | undefined
        if (!passedDraft) continue
        if (format === 'md') {
          blocks.push(`\n## 第 ${p.chapter_index} 章 ${p.title}\n\n${passedDraft.content.trim()}\n`)
        } else {
          blocks.push(
            `\n第 ${p.chapter_index} 章 ${p.title}\n${'─'.repeat(40)}\n\n${passedDraft.content.trim()}\n`
          )
        }
      }
      const body = blocks.join('\n')

      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const safe = (filename ?? project.name).replace(/[\\/:*?"<>|]/g, '_')
      const ext = format === 'md' ? 'md' : 'txt'
      const dialogOpts = {
        title: '导出全文',
        defaultPath: `${safe}.${ext}`,
        filters: [
          format === 'md'
            ? { name: 'Markdown', extensions: ['md'] }
            : { name: 'Text', extensions: ['txt'] }
        ]
      }
      const result = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)
      if (result.canceled || !result.filePath) return { path: null }
      await writeFile(result.filePath, body, 'utf-8')
      return { path: result.filePath }
    }
  )

  ipcMain.handle('chapters:manualOverride', (_e, reviewId: number) => {
    getDb()
      .prepare(
        `UPDATE chapter_reviews SET passed = 1, manual_override = 1
           WHERE id = ?`
      )
      .run(reviewId)
  })

  ipcMain.handle('chapters:getManuscript', (_e, projectId: number): string => {
    return getManuscript(getDb(), projectId)
  })

  ipcMain.handle(
    'chapters:updatePlan',
    (_e, planId: number, raw: unknown): ChapterPlan => {
      const patch = z
        .object({
          title: z.string().min(1).max(200).optional(),
          wordTarget: z.number().int().min(100).max(50000).optional(),
          purpose: z.string().max(2000).optional(),
          povCharacter: z.string().max(200).optional(),
          openingHook: z.string().max(2000).optional(),
          endingBeat: z.string().max(2000).optional(),
          involvedCharacters: z.array(z.string()).optional(),
          foreshadow: z.array(z.string()).optional(),
          callbacks: z.array(z.string()).optional(),
          bannedInChapter: z.array(z.string()).optional()
        })
        .parse(raw)
      const db = getDb()
      const existing = db
        .prepare('SELECT * FROM chapter_plans WHERE id = ?')
        .get(planId) as ChapterPlanRow | undefined
      if (!existing) throw new Error(`章节计划 #${planId} 不存在`)
      const next = {
        title: patch.title ?? existing.title,
        word_target: patch.wordTarget ?? existing.word_target,
        purpose: patch.purpose ?? existing.purpose,
        pov_character: patch.povCharacter ?? existing.pov_character,
        opening_hook: patch.openingHook ?? existing.opening_hook,
        ending_beat: patch.endingBeat ?? existing.ending_beat,
        involved_characters:
          patch.involvedCharacters !== undefined
            ? JSON.stringify(patch.involvedCharacters)
            : existing.involved_characters,
        foreshadow:
          patch.foreshadow !== undefined
            ? JSON.stringify(patch.foreshadow)
            : existing.foreshadow,
        callbacks:
          patch.callbacks !== undefined
            ? JSON.stringify(patch.callbacks)
            : existing.callbacks,
        banned_in_chapter:
          patch.bannedInChapter !== undefined
            ? JSON.stringify(patch.bannedInChapter)
            : existing.banned_in_chapter
      }
      db.prepare(
        `UPDATE chapter_plans SET
            title = ?, word_target = ?, purpose = ?, pov_character = ?,
            opening_hook = ?, ending_beat = ?, involved_characters = ?,
            foreshadow = ?, callbacks = ?, banned_in_chapter = ?
          WHERE id = ?`
      ).run(
        next.title,
        next.word_target,
        next.purpose,
        next.pov_character,
        next.opening_hook,
        next.ending_beat,
        next.involved_characters,
        next.foreshadow,
        next.callbacks,
        next.banned_in_chapter,
        planId
      )
      const updated = db
        .prepare('SELECT * FROM chapter_plans WHERE id = ?')
        .get(planId) as ChapterPlanRow
      return rowToPlan(updated)
    }
  )
}
