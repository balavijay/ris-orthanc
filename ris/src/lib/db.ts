import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from './schema';
import { nowIso } from './date-utils';

declare global {
  // eslint-disable-next-line no-var
  var __risSqliteDb: Database.Database | undefined;
}

export function resolveDbPath(): string {
  const configured = process.env.RIS_DB_PATH?.trim();
  if (configured) {
    return path.isAbsolute(configured)
      ? configured
      : path.resolve(process.cwd(), configured);
  }
  return path.resolve(process.cwd(), 'data', 'ris.db');
}

export function createDbConnection(dbPath = resolveDbPath()): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return db;
}

export function getDb(): Database.Database {
  if (!globalThis.__risSqliteDb) {
    globalThis.__risSqliteDb = createDbConnection();
  }
  return globalThis.__risSqliteDb;
}

export function closeDb(): void {
  if (globalThis.__risSqliteDb) {
    globalThis.__risSqliteDb.close();
    globalThis.__risSqliteDb = undefined;
  }
}

export interface AuditLogInput {
  event_type: string;
  actor_username?: string | null;
  record_id?: string | null;
  accession_number?: string | null;
  study_instance_uid?: string | null;
  source_tier?: string | null;
  target_tier?: string | null;
  details?: string | null;
}

export function writeAuditLog(
  db: Database.Database,
  input: AuditLogInput
): number {
  const stmt = db.prepare(`
    INSERT INTO audit_logs (
      event_type, actor_username, record_id, accession_number,
      study_instance_uid, source_tier, target_tier, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const info = stmt.run(
    input.event_type,
    input.actor_username ?? null,
    input.record_id ?? null,
    input.accession_number ?? null,
    input.study_instance_uid ?? null,
    input.source_tier ?? null,
    input.target_tier ?? null,
    input.details ?? null,
    nowIso()
  );
  return Number(info.lastInsertRowid);
}
