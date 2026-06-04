import { ipcMain } from 'electron'
import { z } from 'zod'
import { getDb } from '../db'
import type { Project, ProjectInput } from '@shared/types'

interface ProjectRow {
  id: number
  name: string
  user_idea: string
  target_word_count: number
  global_rules: string
  current_node_id: string | null
  default_provider_id: number | null
  created_at: string
  updated_at: string
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    userIdea: row.user_idea,
    targetWordCount: row.target_word_count,
    globalRules: row.global_rules,
    currentNodeId: row.current_node_id,
    defaultProviderId: row.default_provider_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

const ProjectInputSchema = z.object({
  name: z.string().min(1).max(200),
  userIdea: z.string().max(20000).optional(),
  targetWordCount: z.number().int().positive().max(200000).optional(),
  globalRules: z.string().max(20000).optional(),
  defaultProviderId: z.number().int().nullable().optional()
})

const ProjectUpdateSchema = ProjectInputSchema.partial()

function getProjectOrThrow(id: number): ProjectRow {
  const row = getDb().prepare('SELECT * FROM projects WHERE id = ?').get(id) as
    | ProjectRow
    | undefined
  if (!row) throw new Error(`Project ${id} not found`)
  return row
}

export function registerProjectHandlers(): void {
  ipcMain.handle('projects:list', () => {
    const rows = getDb()
      .prepare('SELECT * FROM projects ORDER BY updated_at DESC')
      .all() as ProjectRow[]
    return rows.map(rowToProject)
  })

  ipcMain.handle('projects:get', (_e, id: number) => {
    return rowToProject(getProjectOrThrow(id))
  })

  ipcMain.handle('projects:create', (_e, raw: unknown) => {
    const input = ProjectInputSchema.parse(raw) as ProjectInput
    const db = getDb()
    const txn = db.transaction((p: ProjectInput) => {
      const info = db
        .prepare(
          `INSERT INTO projects (name, user_idea, target_word_count, global_rules, default_provider_id)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          p.name,
          p.userIdea ?? '',
          p.targetWordCount ?? 8000,
          p.globalRules ?? '',
          p.defaultProviderId ?? null
        )
      const projectId = Number(info.lastInsertRowid)
      db.prepare('INSERT INTO project_memories (project_id, content) VALUES (?, ?)').run(
        projectId,
        ''
      )
      return projectId
    })
    const projectId = txn(input)
    return rowToProject(getProjectOrThrow(projectId))
  })

  ipcMain.handle('projects:update', (_e, id: number, raw: unknown) => {
    const input = ProjectUpdateSchema.parse(raw)
    const db = getDb()
    const existing = getProjectOrThrow(id)
    const next = {
      name: input.name ?? existing.name,
      user_idea: input.userIdea ?? existing.user_idea,
      target_word_count: input.targetWordCount ?? existing.target_word_count,
      global_rules: input.globalRules ?? existing.global_rules,
      default_provider_id:
        input.defaultProviderId !== undefined
          ? input.defaultProviderId
          : existing.default_provider_id
    }
    db.prepare(
      `UPDATE projects
         SET name = ?, user_idea = ?, target_word_count = ?, global_rules = ?, default_provider_id = ?,
             updated_at = datetime('now')
         WHERE id = ?`
    ).run(
      next.name,
      next.user_idea,
      next.target_word_count,
      next.global_rules,
      next.default_provider_id,
      id
    )
    return rowToProject(getProjectOrThrow(id))
  })

  ipcMain.handle('projects:remove', (_e, id: number) => {
    getDb().prepare('DELETE FROM projects WHERE id = ?').run(id)
  })

  ipcMain.handle('projects:getMemory', (_e, id: number): string => {
    const row = getDb()
      .prepare('SELECT content FROM project_memories WHERE project_id = ?')
      .get(id) as { content: string } | undefined
    return row?.content ?? ''
  })

  ipcMain.handle('projects:setMemory', (_e, id: number, content: string) => {
    if (typeof content !== 'string') throw new Error('content must be a string')
    if (content.length > 200000) throw new Error('memory too large (>200KB)')
    const db = getDb()
    db.prepare(
      `INSERT INTO project_memories (project_id, content, updated_at)
         VALUES (?, ?, datetime('now'))
       ON CONFLICT(project_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
    ).run(id, content)
  })
}
