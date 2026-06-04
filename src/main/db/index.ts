import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { runMigrations } from './schema'

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (db) return db
  const dir = join(app.getPath('userData'), 'data')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'short-novel-workflow.db')
  db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  return db
}

export function closeDb(): void {
  db?.close()
  db = null
}
