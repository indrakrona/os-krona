import { join } from 'path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema';

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;
export { schema };

const MIGRATIONS = join(__dirname, '..', '..', 'drizzle');

/**
 * DATABASE_URL=postgres://… uses PostgreSQL (production).
 * DATABASE_URL=pglite:./data or no DATABASE_URL uses embedded PGlite (development, tests):
 * a folder path keeps data on disk, "pglite:memory" keeps it in memory.
 */
export async function createDb(url = process.env.DATABASE_URL): Promise<{ db: DB; close: () => Promise<void> }> {
  if (url && /^postgres(ql)?:\/\//.test(url)) {
    const { Pool } = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    const pool = new Pool({ connectionString: url, max: 10 });
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS });
    return { db: db as unknown as DB, close: () => pool.end() };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const target = (url ?? 'pglite:./data').replace(/^pglite:/, '');
  const client = target === 'memory' ? new PGlite() : new PGlite(target);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return { db: db as unknown as DB, close: () => client.close() };
}
