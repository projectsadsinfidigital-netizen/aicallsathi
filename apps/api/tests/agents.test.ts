/**
 * AI Agent Studio through the HTTP API: templates, CRUD, plan limits, draft →
 * publish → versions → rollback, knowledge, simulated test conversations,
 * extraction, applying results to a CRM lead, and permissions.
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
let agentUser: TestUser;
let ownerT: string;
let managerT: string;
let salesT: string;
let orgId: string;
let agentId: string;

const A = () => `/organizations/${orgId}/agents`;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  owner = await createTestUser(db, { email: 'owner@agents.test' });
  manager = await createTestUser(db, { email: 'manager@agents.test' });
  agentUser = await createTestUser(db, { email: 'sales@agents.test' });
  ownerT = await tokenFor(owner);
  managerT = await tokenFor(manager);
  salesT = await tokenFor(agentUser);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Skyline Homes', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, manager, 'manager');
  await addMemberViaInvitation(db, owner, orgId, agentUser, 'sales_agent');
});
afterAll(() => db.close());

describe('templates and creation', () => {
  it('lists 9 templates personalized with the organization name', async () => {
    const res = await api(app, salesT).get(`${A()}/templates`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(9);
    expect(res.body.data[0].config.disclosures.aiDisclosure).toBe("I'm an AI assistant calling on behalf of Skyline Homes.");
  });

  it('creates an agent from a template; sales agents and viewers cannot', async () => {
    const res = await api(app, managerT).post(A(), { name: 'Site visit bot', templateKey: 'real_estate' });
    expect(res.status).toBe(201);
    agentId = res.body.data.id;
    expect(res.body.data).toMatchObject({ status: 'draft', templateKey: 'real_estate', industry: 'Real estate', currentVersion: null, hasUnpublishedChanges: true });
    expect(res.body.data.draftConfig.qualificationQuestions.map((q: { key: string }) => q.key)).toContain('budget');
    expect((await api(app, salesT).post(A(), { name: 'Nope' })).status).toBe(403);
    expect((await api(app, salesT).get(A())).body.data).toHaveLength(1);
    expect((await api(app, ownerT).post(A(), { name: 'Bad', templateKey: 'nope' })).status).toBe(404);
  });

  it('Starter allows a single agent', async () => {
    const user = await createTestUser(db);
    const t = await tokenFor(user);
    const org = (await api(app, t).post('/organizations', { name: 'Small Co' })).body.data.organization.id;
    await activateTestSubscription(db, org, 'starter');
    expect((await api(app, t).post(`/organizations/${org}/agents`, { name: 'One' })).status).toBe(201);
    const second = await api(app, t).post(`/organizations/${org}/agents`, { name: 'Two' });
    expect(second.status).toBe(402);
    expect(second.body.error.code).toBe('PLAN_LIMIT_REACHED');
  });

  it('requires a subscription', async () => {
    const user = await createTestUser(db);
    const t = await tokenFor(user);
    const org = (await api(app, t).post('/organizations', { name: 'Unpaid Co' })).body.data.organization.id;
    expect((await api(app, t).post(`/organizations/${org}/agents`, { name: 'X' })).status).toBe(402);
  });
});

describe('draft, publish, versions and rollback', () => {
  it('refuses to publish an incomplete agent and lists the problems', async () => {
    const blank = (await api(app, ownerT).post(A(), { name: 'Blank' })).body.data;
    const res = await api(app, ownerT).post(`${A()}/${blank.id}/publish`, {});
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('AGENT_NOT_READY');
    expect(res.body.error.details.problems).toEqual(expect.arrayContaining(['Add a greeting.']));
  });

  it('publishes v1 (publish permission required)', async () => {
    expect((await api(app, managerT).post(`${A()}/${agentId}/publish`, {})).status).toBe(403);
    const res = await api(app, ownerT).post(`${A()}/${agentId}/publish`, { changeNote: 'First version' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'published', currentVersion: 1, hasUnpublishedChanges: false });
  });

  it('draft edits do not affect the published version until published again', async () => {
    const agent = (await api(app, managerT).get(`${A()}/${agentId}`)).body.data;
    const config = { ...agent.draftConfig, greeting: 'Namaste! Welcome to Skyline Homes.' };
    const res = await api(app, managerT).patch(`${A()}/${agentId}`, { config, description: 'Updated' });
    expect(res.body.data).toMatchObject({ hasUnpublishedChanges: true, description: 'Updated' });
    expect(res.body.data.publishedConfig.greeting).not.toBe(config.greeting);
    await api(app, ownerT).post(`${A()}/${agentId}/publish`, { changeNote: 'New greeting' });
    const versions = (await api(app, salesT).get(`${A()}/${agentId}/versions`)).body.data;
    expect(versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(versions[0]).toMatchObject({ changeNote: 'New greeting', publishedBy: { id: owner.id } });
  });

  it('rolls back by publishing an old version as the newest', async () => {
    const res = await api(app, ownerT).post(`${A()}/${agentId}/rollback`, { version: 1 });
    expect(res.status).toBe(200);
    expect(res.body.data.currentVersion).toBe(3);
    expect(res.body.data.draftConfig.greeting).not.toContain('Namaste');
    const v3 = (await api(app, ownerT).get(`${A()}/${agentId}/versions`)).body.data[0];
    expect(v3).toMatchObject({ version: 3, rolledBackFrom: 1, changeNote: 'Rolled back to version 1' });
    expect((await api(app, ownerT).post(`${A()}/${agentId}/rollback`, { version: 99 })).status).toBe(404);
  });

  it('rejects invalid configuration', async () => {
    const res = await api(app, managerT).patch(`${A()}/${agentId}`, { config: { maxCallDurationSeconds: 5, qualificationQuestions: [{ key: 'Bad Key', question: '' }] } });
    expect(res.status).toBe(422);
  });
});

describe('knowledge, preview and simulated tests', () => {
  let runId: string;
  let leadId: string;

  it('adds knowledge and shows it in the compiled prompt with guardrails', async () => {
    const doc = await api(app, managerT).post(`${A()}/${agentId}/knowledge`, {
      title: 'Skyline Heights',
      content: 'Skyline Heights is in Baner, Pune and offers 2BHK and 3BHK apartments.\n\nThe sales office is open from 10am to 7pm, Monday to Saturday.',
    });
    expect(doc.status).toBe(201);
    const preview = (await api(app, salesT).get(`${A()}/${agentId}/preview`)).body.data;
    expect(preview.systemPrompt).toContain('Skyline Heights is in Baner');
    expect(preview.systemPrompt).toContain('NON-NEGOTIABLE RULES');
    expect(preview.opening[0].text).toContain('AI assistant');
    expect(preview.problems).toEqual([]);
  });

  it('runs a simulated conversation that answers only from knowledge', async () => {
    const start = await api(app, managerT).post(`${A()}/${agentId}/test-runs`, { target: 'published' });
    expect(start.status).toBe(201);
    runId = start.body.data.id;
    expect(start.body.data).toMatchObject({ engine: 'mock', status: 'active', version: 3 });
    const say = async (text: string) => (await api(app, managerT).post(`${A()}/${agentId}/test-runs/${runId}/messages`, { text })).body.data;
    let run = await say('What are your sales office timings?');
    expect(run.transcript.at(-2).text).toContain('10am to 7pm');
    run = await say('What is the price of a 3BHK?');
    expect(run.transcript.at(-2).basis).toBe('guardrail:no_approved_answer');
    for (const line of ["I'm looking for a 3BHK", 'Baner, Pune', 'about 1.5 crore', 'within a month', 'no', 'yes', 'Saturday at 11 am']) run = await say(line);
    expect(run.status).toBe('completed');
    expect(run.extraction).toMatchObject({
      intent: 'interested',
      budget: { amount: 15_000_000, currency: 'INR' },
      timeline: 'within_1_month',
      appointmentInterest: true,
      nextAction: 'book_appointment',
      leadTemperature: 'hot',
      unansweredQuestions: ['What is the price of a 3BHK?'],
    });
    const ended = await api(app, managerT).post(`${A()}/${agentId}/test-runs/${runId}/messages`, { text: 'hello?' });
    expect(ended.status).toBe(409);
  });

  it('test runs are private to their creator', async () => {
    expect((await api(app, managerT).get(`${A()}/${agentId}/test-runs`)).body.data).toHaveLength(1);
    expect((await api(app, salesT).get(`${A()}/${agentId}/test-runs`)).status).toBe(403);
    expect((await api(app, ownerT).get(`${A()}/${agentId}/test-runs`)).body.data).toHaveLength(1); // agents.publish sees all
  });

  it('applies the extraction to a CRM lead with a SIMULATED note', async () => {
    leadId = (await api(app, managerT).post(`/organizations/${orgId}/crm/leads`, { contact: { email: 'buyer@example.com' } })).body.data.id;
    const res = await api(app, managerT).post(`${A()}/${agentId}/test-runs/${runId}/apply-to-lead`, { leadId });
    expect(res.status).toBe(200);
    expect(res.body.data.appliedLeadId).toBe(leadId);
    const lead = (await api(app, managerT).get(`/organizations/${orgId}/crm/leads/${leadId}`)).body.data;
    expect(lead).toMatchObject({ budgetAmount: 15_000_000, budgetCurrency: 'INR', purchaseTimeline: 'within_1_month', appointmentInterest: true, lastCallOutcome: 'interested' });
    const notes = (await api(app, managerT).get(`/organizations/${orgId}/crm/leads/${leadId}/notes`)).body.data;
    expect(notes[0].body).toMatch(/^\[SIMULATED test conversation/);
  });
});

describe('clone, archive and isolation', () => {
  it('clones config and knowledge', async () => {
    const res = await api(app, managerT).post(`${A()}/${agentId}/clone`);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: 'Site visit bot (copy)', status: 'draft', currentVersion: null, knowledgeCount: 1 });
  });

  it('archives and restores; archived agents cannot be edited', async () => {
    const archived = await api(app, managerT).post(`${A()}/${agentId}/archive`);
    expect(archived.body.data.status).toBe('archived');
    expect((await api(app, managerT).patch(`${A()}/${agentId}`, { name: 'x' })).status).toBe(409);
    expect((await api(app, managerT).get(A())).body.data.map((a: { id: string }) => a.id)).not.toContain(agentId);
    const restored = await api(app, managerT).post(`${A()}/${agentId}/restore`);
    expect(restored.body.data).toMatchObject({ status: 'published', currentVersion: 3 });
  });

  it('other tenants cannot see or test agents', async () => {
    const t = await tokenFor(await createTestUser(db));
    expect((await api(app, t).get(`${A()}/${agentId}`)).status).toBe(404);
    expect((await api(app, t).post(`${A()}/${agentId}/test-runs`, {})).status).toBe(404);
  });
});
