import { expect } from 'vitest';
import { withServiceContext, type Database } from '../src/index.js';

export async function expectDbError(promise: Promise<unknown>, code: string, message?: string) {
  await expect(promise).rejects.toMatchObject(message ? { code, message } : { code });
}

/** Read with RLS bypassed — to verify that data really did (not) change. */
export function asService<T>(db: Database, sql: string, params: unknown[] = []) {
  return withServiceContext(db, {}, (tx) => tx.query<T>(sql, params)).then((r) => r.rows);
}
