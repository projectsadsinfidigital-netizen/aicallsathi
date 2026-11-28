/**
 * The pre-communication guard. Every call (manual, campaign or workflow) is
 * checked at the moment of dialing, in this order (all checks are evaluated and
 * reported so customers can see every reason):
 *  1 channel-specific consent   2 suppression list   3 Do Not Contact
 *  4 country rules              5/6 local time inside the permitted window
 *  7 provider capability        8 organization permissions of the acting member
 *  9 subscription entitlements  10 provider account status   11 usage limits
 * The decision is logged to compliance_events. VoxLead provides these controls;
 * it does not guarantee legal compliance.
 */
import type { Queryable } from '@voxlead/database';
import type { ComplianceCheckDTO } from '@voxlead/shared-types';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import type { ApiConfig } from '../config.js';
import { allowedEnvironments } from '../modules/integrations.js';
import { inWindow } from './time.js';

export const CALLING_PROVIDERS = ['mock', 'twilio'];

export interface GuardInput {
  orgId: string;
  contactId: string;
  toNumber: string | null;
  actorUserId: string | null;
  providerAccountId: string;
  action: 'manual_call' | 'campaign_call' | 'workflow_call';
  /** Campaign/workflow calls need an existing consent record; manual calls may record one from the user's attestation. */
  requireConsentRecord: boolean;
  countryCode?: string | null;
  window?: { timezone: string; start: string; end: string; days: number[] } | null;
  extraFeature?: string;
  context?: Record<string, unknown>;
}

export async function checkVoiceCommunication(tx: Queryable, config: ApiConfig, input: GuardInput, now = new Date()): Promise<ComplianceCheckDTO & { consentRecordId: string | null }> {
  const checks: ComplianceCheckDTO['checks'] = [];
  const add = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, ...(detail ? { detail } : {}) });

  const contact = (await tx.query<Record<string, any>>(`select id, phone, email, do_not_contact from public.contacts where id = $1 and organization_id = $2 and deleted_at is null`, [input.contactId, input.orgId])).rows[0];
  const phone = input.toNumber ?? contact?.phone ?? null;

  const consent = (await tx.query<{ id: string }>(`select id from public.consent_records where contact_id = $1 and channel = 'voice' and withdrawn_at is null`, [input.contactId])).rows[0];
  add('consent', !!consent || !input.requireConsentRecord, consent ? undefined : input.requireConsentRecord ? 'No active voice consent record' : 'Will be recorded from your confirmation');

  const suppressed = phone
    ? (await tx.query(`select 1 from public.suppression_list where organization_id = $1 and channel in ('all','voice') and lower(value) in (lower($2), lower(coalesce($3, '')))`, [input.orgId, phone, contact?.email ?? null])).rows[0]
    : undefined;
  add('suppression_list', !suppressed, suppressed ? 'Number is on the suppression list' : undefined);
  add('do_not_contact', !!contact && !contact.do_not_contact, !contact ? 'Contact not found' : contact.do_not_contact ? 'Contact is marked Do Not Contact' : undefined);

  if (input.countryCode) {
    const country = phone ? parsePhoneNumberFromString(phone)?.country : undefined;
    add('country_rules', !!phone && country === input.countryCode, country === input.countryCode ? undefined : `Number is not a ${input.countryCode} number`);
  } else add('country_rules', !!phone, phone ? undefined : 'No phone number');

  if (input.window) {
    const ok = inWindow(now, input.window.timezone, input.window.start, input.window.end, input.window.days);
    add('calling_window', ok, ok ? undefined : `Outside ${input.window.start}–${input.window.end} (${input.window.timezone})`);
  }

  const acc = (await tx.query<Record<string, any>>(`select provider, status, environment from public.provider_accounts where id = $1 and organization_id = $2`, [input.providerAccountId, input.orgId])).rows[0];
  add('provider_capability', !!acc && CALLING_PROVIDERS.includes(acc.provider), acc && !CALLING_PROVIDERS.includes(acc.provider) ? `Calling via ${acc.provider} is not available` : undefined);

  const perm = input.actorUserId
    ? (
        await tx.query(
          `select 1 from public.organization_members m join public.role_permissions rp on rp.role_id = m.role_id join public.permissions p on p.id = rp.permission_id
            join public.organizations o on o.id = m.organization_id
            where m.organization_id = $1 and m.user_id = $2 and m.status = 'active' and o.status = 'active' and p.key = 'calls.make'`,
          [input.orgId, input.actorUserId],
        )
      ).rows[0]
    : undefined;
  add('organization_permissions', !!perm, perm ? undefined : 'The responsible member can no longer make calls');

  const ent = (await tx.query<{ e: any }>(`select app.organization_entitlements($1) as e`, [input.orgId])).rows[0]!.e;
  const featureOk = ent.hasAccess && ent.features.ai_agent_basic && (!input.extraFeature || ent.features[input.extraFeature]);
  add('subscription_entitlements', !!featureOk, featureOk ? undefined : 'The plan does not include this');

  const accOk = !!acc && acc.status === 'connected' && allowedEnvironments(config.integrationMode).includes(acc.environment);
  add('provider_account_status', accOk, accOk ? undefined : 'Provider account is not connected or not allowed on this server');

  const active = (await tx.query<{ n: number }>(`select count(*)::int n from public.calls where organization_id = $1 and status in ('queued','initiated','ringing','in_progress')`, [input.orgId])).rows[0]!.n;
  add('usage_limits', active < config.voice.maxActiveCallsPerOrg, active < config.voice.maxActiveCallsPerOrg ? undefined : 'Too many calls in progress');

  const reasons = checks.filter((c) => !c.ok).map((c) => c.detail ?? c.name);
  const allowed = reasons.length === 0;
  await tx.query(
    `insert into public.compliance_events (organization_id, contact_id, channel, action, allowed, reasons, context) values ($1, $2, 'voice', $3, $4, $5, $6::jsonb)`,
    [input.orgId, contact ? input.contactId : null, input.action, allowed, reasons, JSON.stringify({ ...input.context, checks })],
  );
  return { allowed, reasons, checks, consentRecordId: consent?.id ?? null };
}
