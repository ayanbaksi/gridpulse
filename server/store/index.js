// The one place that picks the storage engine: PostgreSQL when DATABASE_URL is set, otherwise
// SQLite at DATABASE_FILE. Both stores have the same interface (./README.md).
import { createSqliteStore } from './sqlite.js';

export const storageEngine = (config) => (config.databaseUrl ? 'postgres' : 'sqlite');

/** Opens the configured store. Logs which engine, never the URL or its password. */
export async function openStore(config, { logger = console } = {}) {
  if (storageEngine(config) === 'postgres') {
    const { createPostgresStore } = await import('./postgres.js'); // `pg` only loads when it's used
    const store = await createPostgresStore(config.databaseUrl, { logger });
    logger.log?.('Storage: PostgreSQL');
    return store;
  }
  const store = createSqliteStore(config.databaseFile);
  logger.log?.('Storage: SQLite');
  return store;
}
