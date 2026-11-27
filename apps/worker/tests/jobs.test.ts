import { asUser, createTestDatabase, createTestOrganization, createTestUser } from '@voxlead/database/testing';
import { describe, expect, it } from 'vitest';
import { processSystemJob } from '../src/jobs.js';

describe('system jobs', () => {
  it('answers ping', async () => {
    const result = await processSystemJob({ name: 'system.ping', data: { requestedAt: new Date().toISOString() } });
    expect(result.ok).toBe(true);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('rejects unknown jobs', async () => {
    await expect(processSystemJob({ name: 'nope', data: {} } as never)).rejects.toThrow('Unknown system job');
  });
});

describe('billing.sweep', () => {
  it('requires a database', async () => {
    await expect(processSystemJob({ name: 'billing.sweep', data: {} })).rejects.toThrow('DATABASE_URL');
  });

  it('expires ended trials through the real migration function', async () => {
    const { db, pglite } = await createTestDatabase();
    const user = await createTestUser(db);
    const org = await createTestOrganization(db, user, 'Sweep Co', { plan: null });
    await asUser(db, user, (tx) => tx.query(`select public.start_trial($1, 'starter')`, [org]));
    await db.query(`update public.subscriptions set trial_ends_at = now() - interval '1 second' where organization_id = $1`, [org]);

    expect(await processSystemJob({ name: 'billing.sweep', data: {} }, { db })).toEqual({ ok: true, transitioned: 1 });
    const { rows } = await db.query<{ status: string }>(`select status from public.subscriptions where organization_id = $1`, [org]);
    expect(rows[0]?.status).toBe('expired');
    expect(await processSystemJob({ name: 'billing.sweep', data: {} }, { db })).toEqual({ ok: true, transitioned: 0 });
    await pglite.close();
  }, 60_000);
});
