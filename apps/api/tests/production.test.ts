/**
 * NODE_ENV=production: no simulators anywhere. Customers connect their own provider
 * accounts; the landing demo is "off" until its live line is set up in the admin panel.
 */
import { randomBytes } from 'node:crypto';
import type { Database } from '@voxlead/database';
import { createTestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { parseKey } from '../src/integrations/crypto.js';
import { api, setupTestApp, tokenFor } from './helpers.js';

const base = { DATABASE_URL: 'postgres://x', SUPABASE_URL: 'http://s.test', NODE_ENV: 'production', CREDENTIALS_ENCRYPTION_KEY: randomBytes(32).toString('base64') };

describe('production configuration', () => {
  it('defaults to live and refuses mock modes and a missing encryption key', () => {
    const c = loadConfig(base);
    expect(c.integrationMode).toBe('live');
    expect(c.billing.mode).toBe('live');
    expect(() => loadConfig({ ...base, VOXLEAD_INTEGRATION_MODE: 'mock' })).toThrow(/VOXLEAD_INTEGRATION_MODE=mock/);
    expect(() => loadConfig({ ...base, BILLING_MODE: 'mock' })).toThrow(/BILLING_MODE=mock/);
    expect(() => loadConfig({ ...base, CREDENTIALS_ENCRYPTION_KEY: '' })).toThrow(/CREDENTIALS_ENCRYPTION_KEY/);
    expect(loadConfig({ ...base, VOXLEAD_INTEGRATION_MODE: 'sandbox', BILLING_MODE: 'sandbox' }).integrationMode).toBe('sandbox');
  });

  it('development still defaults to mock', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x', SUPABASE_URL: 'http://s.test' });
    expect([c.integrationMode, c.billing.mode]).toEqual(['mock', 'mock']);
  });
});

describe('production server', () => {
  let app: Express;
  let db: Database;
  let ownerT: string;
  let staffT: string;
  let orgId: string;

  beforeAll(async () => {
    ({ app, db } = await setupTestApp({ nodeEnv: 'production', integrationMode: 'live', credentialsKeyring: { current: parseKey(randomBytes(32).toString('base64')) } }));
    const owner = await createTestUser(db, { email: 'owner@prod.test' });
    const staff = await createTestUser(db, { email: 'staff@prod.test' });
    await db.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.id]);
    [ownerT, staffT] = await Promise.all([tokenFor(owner), tokenFor(staff)]);
    orgId = (await api(app, ownerT).post('/organizations', { name: 'Prod Co' })).body.data.organization.id;
  });
  afterAll(() => db.close());

  it('hides and refuses the simulator for customer integrations', async () => {
    const cat = (await api(app, ownerT).get(`/organizations/${orgId}/integrations/catalog`)).body.data;
    expect(cat.providers.some((p: { key: string }) => p.key === 'mock')).toBe(false);
    expect(cat.providers.every((p: { environments: string[] }) => !p.environments.includes('mock'))).toBe(true);
    const res = await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'mock', environment: 'mock' });
    expect(res.body.error.code).toBe('ENVIRONMENT_NOT_ALLOWED');
  });

  it('turns the landing demo off instead of simulating it', async () => {
    expect((await request(app).get('/api/v1/public/demo-call/config')).body.data.mode).toBe('off');
    const r = await request(app).post('/api/v1/public/demo-call').send({ consent: true, language: 'en-IN', phone: '+919876543210' });
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('DEMO_UNAVAILABLE');
  });

  it('admin panel: reports production and refuses the simulator environment', async () => {
    expect((await api(app, staffT).get('/admin/settings')).body.data.production).toBe(true);
    expect((await api(app, staffT).put('/admin/settings/integration-mode', { mode: 'mock' })).body.error.code).toBe('SIMULATOR_NOT_ALLOWED_IN_PRODUCTION');
    expect((await api(app, staffT).put('/admin/settings/integration-mode', { mode: 'sandbox' })).body.data.integrationMode.value).toBe('sandbox');
  });
});
