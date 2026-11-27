/**
 * CRM through the HTTP API: leads, duplicates, phone normalization, role-based
 * visibility, notes, tasks, bulk actions, pipeline, CSV import/export, custom
 * fields, scoring rules and plan gating.
 */
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let manager: TestUser;
let agent: TestUser;
let ownerT: string;
let managerT: string;
let agentT: string;
let orgId: string;
let stages: Record<string, string>;

const C = () => `/organizations/${orgId}/crm`;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  owner = await createTestUser(db, { email: 'owner@crm-api.test', fullName: 'Olivia Owner' });
  manager = await createTestUser(db, { email: 'manager@crm-api.test' });
  agent = await createTestUser(db, { email: 'agent@crm-api.test', fullName: 'Arjun Agent' });
  ownerT = await tokenFor(owner);
  managerT = await tokenFor(manager);
  agentT = await tokenFor(agent);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Realty Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, manager, 'manager');
  await addMemberViaInvitation(db, owner, orgId, agent, 'sales_agent');
  const config = (await api(app, ownerT).get(`${C()}/config`)).body.data;
  stages = Object.fromEntries(config.stages.map((s: { key: string; id: string }) => [s.key, s.id]));
});
afterAll(() => db.close());

describe('leads', () => {
  let leadId: string;

  it('creates a lead with a normalized Indian phone, default stage/source and a rule-based score', async () => {
    const res = await api(app, ownerT).post(`${C()}/leads`, {
      contact: { firstName: 'Priya', lastName: 'Sharma', email: 'Priya@Example.com', phone: '98765 43210', company: 'Acme' },
      title: '3BHK in Pune',
      requirements: '3BHK near metro',
      budgetAmount: 9_500_000,
      budgetCurrency: 'INR',
      purchaseTimeline: 'within_1_month',
      utmSource: 'facebook',
      utmCampaign: 'diwali',
    });
    expect(res.status).toBe(201);
    leadId = res.body.data.id;
    expect(res.body.data).toMatchObject({
      title: '3BHK in Pune',
      contact: { name: 'Priya Sharma', email: 'priya@example.com', phone: '+919876543210' },
      stage: { key: 'new' },
      source: { key: 'manual' },
      utm: { source: 'facebook', campaign: 'diwali' },
      score: 45, // timeline 20 + budget 15 + requirements 10
    });
  });

  it('detects duplicates by email or phone and can override', async () => {
    const dup = await api(app, ownerT).post(`${C()}/leads`, { contact: { phone: '+91 98765-43210' } });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'DUPLICATE_LEAD', details: { leadId } });
    const check = await api(app, ownerT).get(`${C()}/duplicates?email=PRIYA@example.com`);
    expect(check.body.data[0].leads[0].id).toBe(leadId);
    const forced = await api(app, ownerT).post(`${C()}/leads`, { contact: { email: 'priya@example.com' }, allowDuplicate: true, title: 'Second requirement' });
    expect(forced.status).toBe(201);
    expect(forced.body.data.contact.id).toBe(check.body.data[0].contact.id);
  });

  it('rejects invalid phones and empty contacts', async () => {
    expect((await api(app, ownerT).post(`${C()}/leads`, { contact: { phone: '12' } })).body.error.code).toBe('INVALID_PHONE');
    expect((await api(app, ownerT).post(`${C()}/leads`, { contact: {} })).status).toBe(422);
  });

  it('updates stage, call outcome and appointment interest, which rescore the lead', async () => {
    const res = await api(app, ownerT).patch(`${C()}/leads/${leadId}`, {
      stageId: stages.qualified,
      lastCallOutcome: 'interested',
      appointmentInterest: true,
      assignedTo: agent.id,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ stage: { key: 'qualified' }, assignee: { id: agent.id, name: 'Arjun Agent' }, score: 95 });
    expect(res.body.data.scoreBreakdown.map((b: { name: string }) => b.name)).toContain('Interested on the call');
    const acts = (await api(app, ownerT).get(`${C()}/leads/${leadId}/activities`)).body.data.map((a: { activityType: string }) => a.activityType);
    expect(acts).toEqual(expect.arrayContaining(['lead.created', 'lead.stage_changed', 'lead.assigned', 'lead.call_outcome']));
  });

  it('sales agents see and edit only their assigned leads, and cannot reassign', async () => {
    const list = (await api(app, agentT).get(`${C()}/leads`)).body.data;
    expect(list.items.map((l: { id: string }) => l.id)).toEqual([leadId]);
    expect(list.total).toBe(1);
    const others = (await api(app, ownerT).get(`${C()}/leads?assignedTo=unassigned`)).body.data.items;
    expect((await api(app, agentT).get(`${C()}/leads/${others[0].id}`)).status).toBe(404);
    expect((await api(app, agentT).patch(`${C()}/leads/${leadId}`, { title: 'Updated by agent' })).status).toBe(200);
    const reassign = await api(app, agentT).patch(`${C()}/leads/${leadId}`, { assignedTo: manager.id });
    expect(reassign.status).toBe(403);
  });

  it('agents creating a lead for an existing (hidden) contact get a non-revealing conflict', async () => {
    const res = await api(app, agentT).post(`${C()}/leads`, { contact: { email: 'priya@example.com' }, allowDuplicate: true });
    // The agent can see this contact (one of its leads is assigned to them) so it links:
    expect(res.status).toBe(201);
    await api(app, ownerT).post(`${C()}/leads`, { contact: { email: 'hidden@example.com', firstName: 'Hidden' } });
    const hidden = await api(app, agentT).post(`${C()}/leads`, { contact: { email: 'hidden@example.com' } });
    expect(hidden.status).toBe(409);
    expect(hidden.body.error.code).toBe('DUPLICATE_CONTACT');
    expect(JSON.stringify(hidden.body)).not.toContain('Hidden');
  });

  it('searches, filters, sorts and paginates', async () => {
    const q = (await api(app, ownerT).get(`${C()}/leads?q=acme`)).body.data;
    expect(q.items.every((l: { contact: { company: string } }) => l.contact.company === 'Acme')).toBe(true);
    const hot = (await api(app, ownerT).get(`${C()}/leads?minScore=90`)).body.data;
    expect(hot.items.map((l: { id: string }) => l.id)).toEqual([leadId]);
    const page = (await api(app, ownerT).get(`${C()}/leads?pageSize=2&page=1&sort=score_desc`)).body.data;
    expect(page.items).toHaveLength(2);
    expect(page.items[0].score).toBeGreaterThanOrEqual(page.items[1].score);
    expect(page.total).toBeGreaterThanOrEqual(4);
    const byStage = (await api(app, ownerT).get(`${C()}/leads?stageIds=${stages.qualified}`)).body.data;
    expect(byStage.total).toBe(1);
  });
});

describe('notes, tasks, bulk and pipeline', () => {
  let leadId: string;
  beforeAll(async () => {
    leadId = (await api(app, ownerT).post(`${C()}/leads`, { contact: { email: 'bulk1@example.com' }, assignedTo: agent.id })).body.data.id;
  });

  it('notes: add, list, only the author edits', async () => {
    const note = await api(app, agentT).post(`${C()}/leads/${leadId}/notes`, { body: 'Wants a site visit on Sunday' });
    expect(note.status).toBe(201);
    expect(note.body.data).toMatchObject({ body: 'Wants a site visit on Sunday', author: { id: agent.id } });
    expect((await api(app, ownerT).patch(`${C()}/notes/${note.body.data.id}`, { body: 'changed' })).status).toBe(404);
    expect((await api(app, agentT).patch(`${C()}/notes/${note.body.data.id}`, { pinned: true })).status).toBe(204);
    expect((await api(app, ownerT).get(`${C()}/leads/${leadId}/notes`)).body.data[0].pinned).toBe(true);
  });

  it('tasks: follow-ups set the lead’s next follow-up and appear in “my tasks”', async () => {
    const due = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const task = await api(app, agentT).post(`${C()}/tasks`, { leadId, title: 'Call back', dueAt: due, taskType: 'call', priority: 'high' });
    expect(task.status).toBe(201);
    expect(task.body.data).toMatchObject({ assignee: { id: agent.id }, status: 'open', priority: 'high' });
    expect((await api(app, agentT).get(`${C()}/leads/${leadId}`)).body.data.nextFollowUpAt).toBe(due);
    const mine = (await api(app, agentT).get(`${C()}/tasks?due=upcoming`)).body.data;
    expect(mine.map((t: { id: string }) => t.id)).toContain(task.body.data.id);
    const done = await api(app, agentT).patch(`${C()}/tasks/${task.body.data.id}`, { status: 'done' });
    expect(done.body.data.completedAt).not.toBeNull();
    expect((await api(app, agentT).get(`${C()}/leads/${leadId}`)).body.data.nextFollowUpAt).toBeNull();
    const other = await api(app, agentT).post(`${C()}/tasks`, { title: 'For manager', assignedTo: manager.id });
    expect(other.status).toBe(403);
  });

  it('bulk: stage and tag for anyone with write; assign and delete need extra permissions', async () => {
    const tag = (await api(app, ownerT).post(`${C()}/tags`, { name: 'VIP', color: '#f59e0b' })).body.data;
    const ids = (await api(app, ownerT).get(`${C()}/leads?pageSize=100`)).body.data.items.map((l: { id: string }) => l.id);
    expect((await api(app, ownerT).post(`${C()}/leads/bulk`, { action: 'add_tag', leadIds: ids, tagId: tag.id })).body.data.affected).toBe(ids.length);
    expect((await api(app, ownerT).get(`${C()}/leads?tagId=${tag.id}`)).body.data.total).toBe(ids.length);
    expect((await api(app, agentT).post(`${C()}/leads/bulk`, { action: 'set_stage', leadIds: ids, stageId: stages.contacted })).body.data.affected).toBeLessThan(ids.length);
    expect((await api(app, agentT).post(`${C()}/leads/bulk`, { action: 'assign', leadIds: ids, assignedTo: null })).status).toBe(403);
    expect((await api(app, agentT).post(`${C()}/leads/bulk`, { action: 'delete', leadIds: ids })).status).toBe(403);
    const del = await api(app, managerT).post(`${C()}/leads/bulk`, { action: 'delete', leadIds: [leadId] });
    expect(del.body.data.affected).toBe(1);
    expect((await api(app, ownerT).get(`${C()}/leads/${leadId}`)).status).toBe(404);
  });

  it('pipeline returns every active stage with counts', async () => {
    const res = await api(app, ownerT).get(`${C()}/pipeline`);
    expect(res.status).toBe(200);
    expect(res.body.data.stages).toHaveLength(9);
    const total = res.body.data.stages.reduce((n: number, s: { count: number }) => n + s.count, 0);
    expect(total).toBe((await api(app, ownerT).get(`${C()}/leads`)).body.data.total);
    const mine = (await api(app, agentT).get(`${C()}/pipeline`)).body.data.stages.reduce((n: number, s: { count: number }) => n + s.count, 0);
    expect(mine).toBe((await api(app, agentT).get(`${C()}/leads`)).body.data.total);
  });
});

describe('custom fields, scoring rules, import and export', () => {
  it('custom fields are validated by type and required flag', async () => {
    const cfg = await api(app, ownerT).post(`${C()}/custom-fields`, { key: 'bhk', label: 'BHK', fieldType: 'select', options: ['1BHK', '2BHK', '3BHK'] });
    expect(cfg.status).toBe(201);
    await api(app, ownerT).post(`${C()}/custom-fields`, { key: 'site_visit', label: 'Site visit date', fieldType: 'date' });
    const ok = await api(app, ownerT).post(`${C()}/leads`, { contact: { email: 'cf@example.com' }, customValues: { bhk: '2BHK', site_visit: '2026-12-05' } });
    expect(ok.body.data.customValues).toEqual({ bhk: '2BHK', site_visit: '2026-12-05' });
    expect((await api(app, ownerT).post(`${C()}/leads`, { contact: { email: 'cf2@example.com' }, customValues: { bhk: '9BHK' } })).body.error.code).toBe('INVALID_CUSTOM_VALUE');
    expect((await api(app, ownerT).post(`${C()}/leads`, { contact: { email: 'cf3@example.com' }, customValues: { nope: 1 } })).body.error.code).toBe('UNKNOWN_CUSTOM_FIELD');
    expect((await api(app, agentT).post(`${C()}/custom-fields`, { key: 'x', label: 'X', fieldType: 'text' })).status).toBe(403);
  });

  it('replacing scoring rules rescores every lead', async () => {
    const res = await api(app, ownerT).put(`${C()}/scoring-rules`, { rules: [{ name: 'Has budget', criterion: 'budget_at_least', params: { amount: 1 }, points: 50 }] });
    expect(res.status).toBe(200);
    expect(res.body.data.scoringRules).toHaveLength(1);
    const leads = (await api(app, ownerT).get(`${C()}/leads?pageSize=100`)).body.data.items;
    expect(new Set(leads.map((l: { score: number }) => l.score))).toEqual(new Set([0, 50]));
  });

  it('imports mapped rows with duplicate handling and per-row errors', async () => {
    const rows = [
      { first_name: 'Ravi', email: 'ravi@example.com', phone: '9123456780', stage: 'Interested', source: 'website', tags: 'Investor; NRI', budget_amount: '5,00,000', bhk: '3BHK' },
      { 'First Name': 'Dup', email: 'priya@example.com' },
      { first_name: 'Bad', phone: '123' },
      { first_name: 'Nostage', email: 'nostage@example.com', stage: 'Imaginary' },
      { company: 'Only Company Pvt Ltd', utm_campaign: 'expo' },
    ];
    const res = await api(app, managerT).post(`${C()}/leads/import`, { fileName: 'leads.csv', duplicateMode: 'skip', rows });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ totalRows: 5, created: 2, skipped: 1, failed: 2 });
    expect(res.body.data.errors.map((e: { row: number }) => e.row)).toEqual([4, 5]);
    const ravi = (await api(app, ownerT).get(`${C()}/leads?q=ravi`)).body.data.items[0];
    expect(ravi).toMatchObject({ stage: { key: 'interested' }, source: { key: 'website' }, contact: { phone: '+919123456780' } });
    expect(ravi.tags.map((t: { name: string }) => t.name).sort()).toEqual(['Investor', 'NRI']);
    const acts = (await api(app, ownerT).get(`${C()}/leads/${ravi.id}/activities`)).body.data;
    expect(acts.at(-1).activityType).toBe('lead.imported');

    const update = await api(app, managerT).post(`${C()}/leads/import`, { duplicateMode: 'update', rows: [{ email: 'ravi@example.com', location: 'Baner, Pune' }] });
    expect(update.body.data).toMatchObject({ updated: 1, created: 0 });
    expect((await api(app, ownerT).get(`${C()}/leads/${ravi.id}`)).body.data.location).toBe('Baner, Pune');
    expect((await api(app, agentT).post(`${C()}/leads/import`, { rows })).status).toBe(403);
  });

  it('exports CSV with custom fields, guarding against formula injection', async () => {
    await api(app, ownerT).post(`${C()}/leads`, { contact: { firstName: '=HYPERLINK("http://evil")', email: 'evil@example.com' } });
    const res = await api(app, managerT).get(`${C()}/leads/export`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="voxlead-leads-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = res.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toContain('first_name,last_name,email,phone');
    expect(lines[0]).toContain(',bhk,site_visit');
    expect(res.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect((await api(app, agentT).get(`${C()}/leads/export`)).status).toBe(403);
  });
});

describe('plan gating and expiry', () => {
  it('Starter organizations get 402 for advanced CRM configuration', async () => {
    const user = await createTestUser(db);
    const t = await tokenFor(user);
    const org = (await api(app, t).post('/organizations', { name: 'Starter Realty', countryCode: 'IN' })).body.data.organization.id;
    await activateTestSubscription(db, org, 'starter');
    const base = `/organizations/${org}/crm`;
    expect((await api(app, t).post(`${base}/leads`, { contact: { email: 'a@starter.test' } })).status).toBe(201);
    for (const [path, body] of [
      ['custom-fields', { key: 'x', label: 'X', fieldType: 'text' }],
      ['stages', { key: 'extra', name: 'Extra' }],
    ] as const) {
      const res = await api(app, t).post(`${base}/${path}`, body);
      expect(res.status, path).toBe(402);
      expect(res.body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    }
    expect((await api(app, t).put(`${base}/scoring-rules`, { rules: [] })).status).toBe(402);
  });

  it('expired organizations can read and export their CRM but not write', async () => {
    const user = await createTestUser(db);
    const t = await tokenFor(user);
    const org = (await api(app, t).post('/organizations', { name: 'Expired Realty', countryCode: 'IN' })).body.data.organization.id;
    await activateTestSubscription(db, org, 'growth');
    await api(app, t).post(`/organizations/${org}/crm/leads`, { contact: { email: 'kept@expired.test' } });
    await db.query(`update public.subscriptions set status = 'expired' where organization_id = $1`, [org]);
    expect((await api(app, t).get(`/organizations/${org}/crm/leads`)).body.data.total).toBe(1);
    expect((await api(app, t).get(`/organizations/${org}/crm/leads/export`)).status).toBe(200);
    const write = await api(app, t).post(`/organizations/${org}/crm/leads`, { contact: { email: 'new@expired.test' } });
    expect(write.status).toBe(402);
    expect(write.body.error.code).toBe('SUBSCRIPTION_REQUIRED');
  });

  it('other tenants cannot reach this organization’s CRM', async () => {
    const outsider = await createTestUser(db);
    const t = await tokenFor(outsider);
    expect((await api(app, t).get(`${C()}/leads`)).status).toBe(404);
    expect((await api(app, t).get(`${C()}/leads/export`)).status).toBe(404);
  });
});
