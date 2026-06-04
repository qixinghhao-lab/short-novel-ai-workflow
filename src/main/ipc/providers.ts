import { ipcMain } from 'electron'
import { z } from 'zod'
import { getDb } from '../db'
import { encryptString, decryptString } from '../crypto'
import { testConnection } from '../ai/testConnection'
import { listModels } from '../ai/client'
import type { FetchModelsResult, ProviderConfig, TestConnectionResult } from '@shared/types'

const ProviderInputSchema = z.object({
  name: z.string().min(1).max(100),
  kind: z.enum(['openai-compatible', 'deepseek']),
  baseUrl: z.string().url(),
  model: z.string().min(1).max(200),
  apiKey: z.string().optional()
})

const ProviderUpdateSchema = ProviderInputSchema.partial()

interface DbRow {
  id: number
  name: string
  kind: 'openai-compatible' | 'deepseek'
  base_url: string
  model: string
  api_key_enc: Buffer | null
  created_at: string
  updated_at: string
}

function rowToConfig(row: DbRow): ProviderConfig {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    baseUrl: row.base_url,
    model: row.model,
    hasKey: !!(row.api_key_enc && row.api_key_enc.length > 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function registerProviderHandlers(): void {
  ipcMain.handle('providers:list', () => {
    const db = getDb()
    const rows = db.prepare('SELECT * FROM providers ORDER BY id ASC').all() as DbRow[]
    return rows.map(rowToConfig)
  })

  ipcMain.handle('providers:create', (_e, raw: unknown) => {
    const input = ProviderInputSchema.parse(raw)
    if (!input.apiKey) throw new Error('API Key is required when creating a provider')
    const db = getDb()
    const enc = encryptString(input.apiKey)
    const info = db
      .prepare(
        `INSERT INTO providers (name, kind, base_url, model, api_key_enc) VALUES (?, ?, ?, ?, ?)`
      )
      .run(input.name, input.kind, input.baseUrl, input.model, enc)
    const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(info.lastInsertRowid) as DbRow
    return rowToConfig(row)
  })

  ipcMain.handle('providers:update', (_e, id: number, raw: unknown) => {
    const input = ProviderUpdateSchema.parse(raw)
    const db = getDb()
    const existing = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as DbRow | undefined
    if (!existing) throw new Error(`Provider ${id} not found`)
    const next = {
      name: input.name ?? existing.name,
      kind: input.kind ?? existing.kind,
      base_url: input.baseUrl ?? existing.base_url,
      model: input.model ?? existing.model,
      api_key_enc: input.apiKey != null ? encryptString(input.apiKey) : existing.api_key_enc
    }
    db.prepare(
      `UPDATE providers
         SET name = ?, kind = ?, base_url = ?, model = ?, api_key_enc = ?, updated_at = datetime('now')
         WHERE id = ?`
    ).run(next.name, next.kind, next.base_url, next.model, next.api_key_enc, id)
    const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as DbRow
    return rowToConfig(row)
  })

  ipcMain.handle('providers:remove', (_e, id: number) => {
    getDb().prepare('DELETE FROM providers WHERE id = ?').run(id)
  })

  ipcMain.handle(
    'providers:fetchModels',
    async (_e, raw: unknown): Promise<FetchModelsResult> => {
      const args = z
        .object({ baseUrl: z.string().url(), apiKey: z.string().min(1) })
        .parse(raw)
      return await fetchModelsImpl(args.baseUrl, args.apiKey)
    }
  )

  ipcMain.handle(
    'providers:fetchModelsForExisting',
    async (_e, id: number): Promise<FetchModelsResult> => {
      const db = getDb()
      const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as DbRow | undefined
      if (!row) throw new Error(`Provider ${id} not found`)
      const apiKey = decryptString(row.api_key_enc)
      if (!apiKey) return { ok: false, ids: [], error: '该 Provider 未存有效 API Key' }
      return await fetchModelsImpl(row.base_url, apiKey)
    }
  )

  ipcMain.handle('providers:test', async (_e, id: number): Promise<TestConnectionResult> => {
    const db = getDb()
    const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as DbRow | undefined
    if (!row) throw new Error(`Provider ${id} not found`)
    const apiKey = decryptString(row.api_key_enc)
    if (!apiKey) {
      return {
        ok: false,
        durationMs: 0,
        error: 'No API key stored or failed to decrypt',
        via: 'chat'
      }
    }
    return await testConnection({
      baseUrl: row.base_url,
      apiKey,
      model: row.model
    })
  })
}

async function fetchModelsImpl(baseUrl: string, apiKey: string): Promise<FetchModelsResult> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 15000)
  try {
    const r = await listModels(baseUrl, apiKey, ac.signal)
    if (r.httpStatus !== 200) {
      return {
        ok: false,
        httpStatus: r.httpStatus,
        ids: [],
        error: `HTTP ${r.httpStatus} — provider 可能不支持 /models，请手动输入模型名`
      }
    }
    if (r.ids.length === 0) {
      return {
        ok: false,
        httpStatus: 200,
        ids: [],
        error: '/models 返回空列表'
      }
    }
    return { ok: true, httpStatus: 200, ids: [...r.ids].sort() }
  } catch (e) {
    return {
      ok: false,
      ids: [],
      error: (e as Error).message.split(apiKey).join('***')
    }
  } finally {
    clearTimeout(timer)
  }
}
