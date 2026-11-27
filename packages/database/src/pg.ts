import pg from 'pg';
import type { Database, QueryResult, Queryable } from './types.js';

export interface PgDatabaseOptions {
  connectionString: string;
  maxConnections?: number;
  /** Enable TLS (required for hosted Supabase). */
  ssl?: boolean;
  applicationName?: string;
}

/** Production/local database backed by node-postgres. */
export function createPgDatabase(options: PgDatabaseOptions): Database {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.maxConnections ?? 10,
    ssl: options.ssl ? { rejectUnauthorized: true } : undefined,
    application_name: options.applicationName ?? 'voxlead',
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const run = async <T>(client: pg.Pool | pg.PoolClient, sql: string, params?: unknown[]) =>
    (await client.query(sql, params as unknown[])) as unknown as QueryResult<T>;

  return {
    query: (sql, params) => run(pool, sql, params),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const tx: Queryable = { query: (sql, params) => run(client, sql, params) };
        const result = await fn(tx);
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
