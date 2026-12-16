// The storage engines the suite runs against: SQLite always, PostgreSQL too when PG_TEST_URL
// is set (e.g. postgres://postgres:postgres@127.0.0.1:5432/postgres). Each Postgres store gets
// a fresh, randomly named database (prefix gridpulse_test_) that is dropped when it closes.
import { after } from 'node:test';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createSqliteStore } from '../server/store/sqlite.js';
import { createPostgresStore } from '../server/store/postgres.js';

export const PG_TEST_URL = process.env.PG_TEST_URL || null;
const quiet = { error() {}, log() {} };
const live = new Set();

async function admin(sql) {
  const client = new pg.Client({ connectionString: PG_TEST_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A new empty database; `url` points at it, `drop()` removes it (idempotent). */
export async function createTestDatabase() {
  const name = `gridpulse_test_${randomBytes(6).toString('hex')}`;
  await admin(`CREATE DATABASE ${name} TEMPLATE template0`);
  const url = new URL(PG_TEST_URL);
  url.pathname = `/${name}`;
  let dropped = false;
  const db = {
    name,
    url: url.toString(),
    async drop() {
      if (dropped) return;
      dropped = true;
      live.delete(db);
      await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    },
  };
  live.add(db);
  return db;
}

async function createPgTestStore() {
  const db = await createTestDatabase();
  const store = await createPostgresStore(db.url, { max: 4, logger: quiet });
  const close = store.close;
  store.close = async () => {
    await close();
    await db.drop();
  };
  return store;
}

export const ENGINES = [{ name: 'sqlite', createStore: async () => createSqliteStore(':memory:') }];
if (PG_TEST_URL) {
  ENGINES.push({ name: 'postgres', createStore: createPgTestStore });
  // A test that fails before closing its store still leaves no database behind.
  after(async () => {
    for (const db of [...live]) await db.drop().catch(() => {});
  });
}
