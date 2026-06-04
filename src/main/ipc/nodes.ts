import { ipcMain } from 'electron'
import { z } from 'zod'
import type Database from 'better-sqlite3'
import { getDb } from '../db'
import { decryptString } from '../crypto'
import { chatCompletionStream } from '../ai/client'
import { CH_NODE_STREAM, emit, makeChunkCoalescer, type NodeStreamEvent } from '../events'
import { cancel, makeKey, register, release } from '../cancel'
import { renderTemplate } from '../parsing'
import { NODE_DEFS, getNodeDef } from '@shared/nodes'
import type {
  Artifact,
  ArtifactKind,
  NodeConfig,
  NodeRun,
  NodeStateView,
  NodeStatus,
  RunNodeInput
} from '@shared/types'

interface ArtifactRow {
  id: number
  project_id: number
  node_id: string
  run_id: number | null
  kind: ArtifactKind
  content: string
  notes: string | null
  created_at: string
}

interface RunRow {
  id: number
  project_id: number
  node_id: string
  prompt_version_id: number | null
  provider_id: number | null
  status: 'pending' | 'running' | 'success' | 'error'
  error: string | null
  duration_ms: number | null
  prompt_tokens: number | null
  completion_tokens: number | null
  started_at: string | null
  finished_at: string | null
  created_at: string
}

interface PromptRow {
  id: number
  project_id: number
  node_id: string
  template: string
  is_current: number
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

const rowToArtifact = (r: ArtifactRow): Artifact => ({
  id: r.id,
  projectId: r.project_id,
  nodeId: r.node_id,
  runId: r.run_id,
  kind: r.kind,
  content: r.content,
  notes: r.notes,
  createdAt: r.created_at
})

const rowToRun = (r: RunRow): NodeRun => ({
  id: r.id,
  projectId: r.project_id,
  nodeId: r.node_id,
  promptVersionId: r.prompt_version_id,
  providerId: r.provider_id,
  status: r.status,
  error: r.error,
  durationMs: r.duration_ms,
  promptTokens: r.prompt_tokens,
  completionTokens: r.completion_tokens,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  createdAt: r.created_at
})

function getCurrentPromptText(db: Database.Database, projectId: number, nodeId: string): string {
  const row = db
    .prepare(
      'SELECT * FROM prompt_versions WHERE project_id = ? AND node_id = ? AND is_current = 1 LIMIT 1'
    )
    .get(projectId, nodeId) as PromptRow | undefined
  if (row) return row.template
  const def = getNodeDef(nodeId)
  if (!def) throw new Error(`Unknown node ${nodeId}`)
  return def.defaultPrompt
}

function getLatestConfirmed(
  db: Database.Database,
  projectId: number,
  nodeId: string
): ArtifactRow | undefined {
  return db
    .prepare(
      `SELECT * FROM artifacts
         WHERE project_id = ? AND node_id = ? AND kind = 'confirmed'
         ORDER BY id DESC LIMIT 1`
    )
    .get(projectId, nodeId) as ArtifactRow | undefined
}

function getLatestArtifact(
  db: Database.Database,
  projectId: number,
  nodeId: string
): ArtifactRow | undefined {
  return db
    .prepare(
      `SELECT * FROM artifacts
         WHERE project_id = ? AND node_id = ?
         ORDER BY id DESC LIMIT 1`
    )
    .get(projectId, nodeId) as ArtifactRow | undefined
}

function buildContextVars(
  db: Database.Database,
  projectId: number,
  nodeId: string,
  revisionInstruction?: string
): Record<string, string> {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
    | ProjectRow
    | undefined
  if (!project) throw new Error(`Project ${projectId} not found`)
  const memoryRow = db
    .prepare('SELECT content FROM project_memories WHERE project_id = ?')
    .get(projectId) as { content: string } | undefined

  const vars: Record<string, string> = {
    userIdea: project.user_idea,
    globalRules: project.global_rules,
    targetWordCount: String(project.target_word_count),
    projectMemory: memoryRow?.content ?? '',
    revisionInstruction: revisionInstruction
      ? `\n【用户提出的修改意见，本次必须遵循】\n${revisionInstruction}`
      : ''
  }

  const def = getNodeDef(nodeId)
  if (!def) throw new Error(`Unknown node ${nodeId}`)
  for (const depId of def.deps) {
    const depDef = getNodeDef(depId)
    const confirmed = getLatestConfirmed(db, projectId, depId)
    if (confirmed) {
      vars[`deps.${depId}`] = confirmed.content
    } else if (depDef?.kind === 'manual') {
      // Manual deps are optional: if user didn't fill them, just inject empty string.
      vars[`deps.${depId}`] = ''
    } else {
      vars[`deps.${depId}`] = `(上游节点「${depId}」尚未确认输出，请先完成它再运行本节点)`
    }
  }
  return vars
}

function getEffectiveConfig(
  db: Database.Database,
  projectId: number,
  nodeId: string
): NodeConfigRow {
  const cfg = db
    .prepare('SELECT * FROM node_configs WHERE project_id = ? AND node_id = ?')
    .get(projectId, nodeId) as NodeConfigRow | undefined
  if (cfg) return cfg
  return {
    project_id: projectId,
    node_id: nodeId,
    provider_id: null,
    temperature: null,
    max_tokens: null,
    top_p: null
  }
}

function getProviderForRun(
  db: Database.Database,
  projectId: number,
  cfg: NodeConfigRow
): ProviderRow {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
    | ProjectRow
    | undefined
  const providerId = cfg.provider_id ?? project?.default_provider_id ?? null
  if (providerId == null) {
    throw new Error('未配置 Provider：请在「设置」里先建一个，并在节点配置或项目里把它设为默认')
  }
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
    | ProviderRow
    | undefined
  if (!row) throw new Error(`Provider ${providerId} 不存在（可能已被删除）`)
  return row
}

const RunNodeSchema = z.object({
  projectId: z.number().int(),
  nodeId: z.string().min(1),
  revisionInstruction: z.string().max(5000).optional()
})

export function registerNodeHandlers(): void {
  ipcMain.handle('nodes:listDefs', () => NODE_DEFS)

  ipcMain.handle('nodes:listStates', (_e, projectId: number): NodeStateView[] => {
    const db = getDb()
    return NODE_DEFS.map((def) => {
      const latestArtifact = getLatestArtifact(db, projectId, def.id)
      const latestRun = db
        .prepare(
          `SELECT * FROM node_runs WHERE project_id = ? AND node_id = ?
             ORDER BY id DESC LIMIT 1`
        )
        .get(projectId, def.id) as RunRow | undefined

      let status: NodeStatus = 'empty'
      if (latestRun?.status === 'running') status = 'running'
      else if (latestArtifact?.kind === 'confirmed') status = 'confirmed'
      else if (latestRun?.status === 'error') status = 'error'
      else if (latestArtifact) status = 'draft'

      return {
        nodeId: def.id,
        status,
        latestRunId: latestRun?.id ?? null,
        latestArtifactId: latestArtifact?.id ?? null,
        lastError: latestRun?.error ?? null
      }
    })
  })

  ipcMain.handle('nodes:getCurrentPrompt', (_e, projectId: number, nodeId: string): string => {
    return getCurrentPromptText(getDb(), projectId, nodeId)
  })

  ipcMain.handle(
    'nodes:setPrompt',
    (_e, projectId: number, nodeId: string, template: string) => {
      if (typeof template !== 'string' || template.length === 0)
        throw new Error('template must be a non-empty string')
      if (template.length > 50000) throw new Error('prompt too large')
      const db = getDb()
      const txn = db.transaction(() => {
        db.prepare(
          `UPDATE prompt_versions SET is_current = 0
             WHERE project_id = ? AND node_id = ?`
        ).run(projectId, nodeId)
        db.prepare(
          `INSERT INTO prompt_versions (project_id, node_id, template, is_current)
             VALUES (?, ?, ?, 1)`
        ).run(projectId, nodeId, template)
      })
      txn()
    }
  )

  ipcMain.handle(
    'nodes:listArtifacts',
    (_e, projectId: number, nodeId: string): Artifact[] => {
      const rows = getDb()
        .prepare(
          `SELECT * FROM artifacts WHERE project_id = ? AND node_id = ?
             ORDER BY id DESC`
        )
        .all(projectId, nodeId) as ArtifactRow[]
      return rows.map(rowToArtifact)
    }
  )

  ipcMain.handle(
    'nodes:listRuns',
    (_e, projectId: number, nodeId: string): NodeRun[] => {
      const rows = getDb()
        .prepare(
          `SELECT * FROM node_runs WHERE project_id = ? AND node_id = ?
             ORDER BY id DESC LIMIT 50`
        )
        .all(projectId, nodeId) as RunRow[]
      return rows.map(rowToRun)
    }
  )

  ipcMain.handle('nodes:getConfig', (_e, projectId: number, nodeId: string): NodeConfig => {
    const cfg = getEffectiveConfig(getDb(), projectId, nodeId)
    return {
      projectId: cfg.project_id,
      nodeId: cfg.node_id,
      providerId: cfg.provider_id,
      temperature: cfg.temperature,
      maxTokens: cfg.max_tokens,
      topP: cfg.top_p
    }
  })

  ipcMain.handle(
    'nodes:setConfig',
    (_e, projectId: number, nodeId: string, raw: unknown): NodeConfig => {
      const patch = z
        .object({
          providerId: z.number().int().nullable().optional(),
          temperature: z.number().min(0).max(2).nullable().optional(),
          maxTokens: z.number().int().positive().max(200000).nullable().optional(),
          topP: z.number().min(0).max(1).nullable().optional()
        })
        .parse(raw)
      const db = getDb()
      const existing = getEffectiveConfig(db, projectId, nodeId)
      const next = {
        provider_id:
          patch.providerId !== undefined ? patch.providerId : existing.provider_id,
        temperature:
          patch.temperature !== undefined ? patch.temperature : existing.temperature,
        max_tokens: patch.maxTokens !== undefined ? patch.maxTokens : existing.max_tokens,
        top_p: patch.topP !== undefined ? patch.topP : existing.top_p
      }
      db.prepare(
        `INSERT INTO node_configs (project_id, node_id, provider_id, temperature, max_tokens, top_p)
           VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, node_id) DO UPDATE SET
           provider_id = excluded.provider_id,
           temperature = excluded.temperature,
           max_tokens = excluded.max_tokens,
           top_p = excluded.top_p`
      ).run(
        projectId,
        nodeId,
        next.provider_id,
        next.temperature,
        next.max_tokens,
        next.top_p
      )
      return {
        projectId,
        nodeId,
        providerId: next.provider_id,
        temperature: next.temperature,
        maxTokens: next.max_tokens,
        topP: next.top_p
      }
    }
  )

  ipcMain.handle(
    'nodes:run',
    async (_e, raw: unknown): Promise<{ runId: number; artifactId: number }> => {
      const input: RunNodeInput = RunNodeSchema.parse(raw)
      const def = getNodeDef(input.nodeId)
      if (!def) throw new Error(`Unknown node ${input.nodeId}`)
      if (def.kind === 'manual')
        throw new Error('manual 节点不能自动运行；请直接保存用户输入并确认')

      const db = getDb()

      // Snapshot the current prompt as a version (so each run has a stable reference).
      const currentTemplate = getCurrentPromptText(db, input.projectId, input.nodeId)
      const snapshotTxn = db.transaction(() => {
        const existing = db
          .prepare(
            `SELECT id FROM prompt_versions
               WHERE project_id = ? AND node_id = ? AND is_current = 1 LIMIT 1`
          )
          .get(input.projectId, input.nodeId) as { id: number } | undefined
        if (existing) return existing.id
        // Materialize the default into a versioned row so node_runs can reference it.
        const info = db
          .prepare(
            `INSERT INTO prompt_versions (project_id, node_id, template, is_current)
               VALUES (?, ?, ?, 1)`
          )
          .run(input.projectId, input.nodeId, currentTemplate)
        return Number(info.lastInsertRowid)
      })
      const promptVersionId = snapshotTxn()

      const cfg = getEffectiveConfig(db, input.projectId, input.nodeId)
      const provider = getProviderForRun(db, input.projectId, cfg)
      const apiKey = decryptString(provider.api_key_enc)
      if (!apiKey) throw new Error('Provider 的 API Key 无法解密')

      const vars = buildContextVars(
        db,
        input.projectId,
        input.nodeId,
        input.revisionInstruction
      )
      const finalPrompt = renderTemplate(currentTemplate, vars)

      const runId = Number(
        db
          .prepare(
            `INSERT INTO node_runs (project_id, node_id, prompt_version_id, provider_id, status, started_at)
               VALUES (?, ?, ?, ?, 'running', datetime('now'))`
          )
          .run(input.projectId, input.nodeId, promptVersionId, provider.id).lastInsertRowid
      )

      const cancelKey = makeKey('node', input.projectId, input.nodeId)
      const ctrl = register(cancelKey)

      const baseEvt: Omit<NodeStreamEvent, 'phase'> = {
        projectId: input.projectId,
        nodeId: input.nodeId,
        runId
      }
      emit(CH_NODE_STREAM, { ...baseEvt, phase: 'start' } satisfies NodeStreamEvent)

      const start = Date.now()
      const chunkBatch = makeChunkCoalescer((text) =>
        emit(CH_NODE_STREAM, {
          ...baseEvt,
          phase: 'chunk',
          chunk: text
        } satisfies NodeStreamEvent)
      )
      try {
        const res = await chatCompletionStream({
          baseUrl: provider.base_url,
          apiKey,
          model: provider.model,
          messages: [{ role: 'user', content: finalPrompt }],
          temperature: cfg.temperature ?? undefined,
          maxTokens: cfg.max_tokens ?? undefined,
          topP: cfg.top_p ?? undefined,
          signal: ctrl.signal,
          onChunk: chunkBatch.push
        })
        chunkBatch.flush()
        const duration = Date.now() - start

        const artifactKind: ArtifactKind = input.revisionInstruction
          ? 'ai_revision'
          : 'ai_output'
        const artifactId = Number(
          db
            .prepare(
              `INSERT INTO artifacts (project_id, node_id, run_id, kind, content)
                 VALUES (?, ?, ?, ?, ?)`
            )
            .run(input.projectId, input.nodeId, runId, artifactKind, res.content)
            .lastInsertRowid
        )

        db.prepare(
          `UPDATE node_runs SET status='success', duration_ms=?, prompt_tokens=?, completion_tokens=?, finished_at=datetime('now')
             WHERE id=?`
        ).run(duration, res.promptTokens ?? null, res.completionTokens ?? null, runId)

        emit(CH_NODE_STREAM, {
          ...baseEvt,
          phase: 'done',
          artifactId
        } satisfies NodeStreamEvent)
        return { runId, artifactId }
      } catch (err) {
        chunkBatch.flush()
        const duration = Date.now() - start
        const message = (err as Error).message.split(apiKey).join('***')
        db.prepare(
          `UPDATE node_runs SET status='error', error=?, duration_ms=?, finished_at=datetime('now')
             WHERE id=?`
        ).run(message, duration, runId)
        emit(CH_NODE_STREAM, {
          ...baseEvt,
          phase: 'error',
          error: message
        } satisfies NodeStreamEvent)
        throw new Error(message)
      } finally {
        release(cancelKey, ctrl)
      }
    }
  )

  ipcMain.handle('nodes:cancelRun', (_e, projectId: number, nodeId: string): boolean => {
    return cancel(makeKey('node', projectId, nodeId))
  })

  ipcMain.handle(
    'nodes:saveManualEdit',
    (_e, projectId: number, nodeId: string, content: string): Artifact => {
      if (typeof content !== 'string') throw new Error('content must be a string')
      const db = getDb()
      const info = db
        .prepare(
          `INSERT INTO artifacts (project_id, node_id, kind, content)
             VALUES (?, ?, 'manual_edit', ?)`
        )
        .run(projectId, nodeId, content)
      const row = db
        .prepare('SELECT * FROM artifacts WHERE id = ?')
        .get(info.lastInsertRowid) as ArtifactRow
      return rowToArtifact(row)
    }
  )

  ipcMain.handle(
    'nodes:saveUserInput',
    (_e, projectId: number, nodeId: string, content: string): Artifact => {
      if (typeof content !== 'string') throw new Error('content must be a string')
      const db = getDb()
      const info = db
        .prepare(
          `INSERT INTO artifacts (project_id, node_id, kind, content)
             VALUES (?, ?, 'user_input', ?)`
        )
        .run(projectId, nodeId, content)
      const row = db
        .prepare('SELECT * FROM artifacts WHERE id = ?')
        .get(info.lastInsertRowid) as ArtifactRow
      return rowToArtifact(row)
    }
  )

  ipcMain.handle(
    'nodes:confirm',
    (_e, projectId: number, nodeId: string, artifactId?: number): Artifact => {
      const db = getDb()
      let target: ArtifactRow | undefined
      if (artifactId != null) {
        target = db
          .prepare('SELECT * FROM artifacts WHERE id = ? AND project_id = ? AND node_id = ?')
          .get(artifactId, projectId, nodeId) as ArtifactRow | undefined
        if (!target) throw new Error(`Artifact ${artifactId} 不属于该节点或不存在`)
      } else {
        target = getLatestArtifact(db, projectId, nodeId)
      }
      if (!target) throw new Error('当前节点还没有任何输出可以确认')

      // Always materialize a NEW confirmed artifact pointing at target's content,
      // so the version history clearly shows which one was chosen as the canonical answer.
      const info = db
        .prepare(
          `INSERT INTO artifacts (project_id, node_id, run_id, kind, content, notes)
             VALUES (?, ?, ?, 'confirmed', ?, ?)`
        )
        .run(
          projectId,
          nodeId,
          target.run_id,
          target.content,
          `confirmed from artifact #${target.id} (${target.kind})`
        )
      db.prepare('UPDATE projects SET current_node_id = ?, updated_at = datetime(\'now\') WHERE id = ?')
        .run(nodeId, projectId)
      const row = db
        .prepare('SELECT * FROM artifacts WHERE id = ?')
        .get(info.lastInsertRowid) as ArtifactRow
      return rowToArtifact(row)
    }
  )

  // Undo a confirmation by deleting the latest 'confirmed' artifact for the node.
  // Returns true if something was unconfirmed, false if there was nothing to undo.
  ipcMain.handle(
    'nodes:unconfirm',
    (_e, projectId: number, nodeId: string): boolean => {
      const db = getDb()
      const latestConfirmed = getLatestConfirmed(db, projectId, nodeId)
      if (!latestConfirmed) return false
      db.prepare('DELETE FROM artifacts WHERE id = ?').run(latestConfirmed.id)
      return true
    }
  )
}
