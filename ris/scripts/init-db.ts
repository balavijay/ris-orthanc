import { closeDb, createDbConnection, resolveDbPath } from '../src/lib/db';

function main() {
  const dbPath = resolveDbPath();
  const db = createDbConnection(dbPath);
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all() as Array<{ name: string }>;

  console.log(`[db:init] SQLite initialized at: ${dbPath}`);
  console.log(
    `[db:init] Tables (${tables.length}): ${tables.map((t) => t.name).join(', ')}`
  );
  closeDb();
}

main();
