/** Turns engine state into the structured extraction stored with a conversation. */
import { PURCHASE_TIMELINE_LABELS, type AgentConfig, type ConversationExtraction, type NextAction } from '@voxlead/shared-types';
import type { EngineState } from './engine.js';

function money(b: NonNullable<ConversationExtraction['budget']>): string {
  if (b.currency) {
    try {
      return new Intl.NumberFormat(b.currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency: b.currency, maximumFractionDigits: 0 }).format(b.amount);
    } catch {
      // fall through
    }
  }
  return b.raw || String(b.amount);
}

export function buildExtraction(config: AgentConfig, state: EngineState): ConversationExtraction {
  const s = state.slots;
  const timeline = s.timeline ?? 'unknown';
  const budget = s.budget ?? null;

  const intent: ConversationExtraction['intent'] =
    state.intent === 'do_not_contact'
      ? 'do_not_contact'
      : state.intent === 'not_interested'
        ? 'not_interested'
        : state.handoffRequested
          ? 'support'
          : s.appointmentInterest || budget || (timeline !== 'unknown' && timeline !== 'later') || state.intent === 'interested'
            ? 'interested'
            : s.callbackTime
              ? 'callback'
              : state.unanswered.length
                ? 'information_request'
                : 'unknown';

  const nextAction: NextAction =
    intent === 'do_not_contact'
      ? 'do_not_contact'
      : intent === 'not_interested'
        ? 'close_lost'
        : state.handoffRequested
          ? 'human_handoff'
          : s.appointmentInterest
            ? 'book_appointment'
            : s.callbackTime
              ? 'schedule_callback'
              : state.unanswered.length
                ? 'send_information'
                : 'nurture';

  let points = 0;
  if (s.appointmentInterest) points += 2;
  if (timeline === 'immediate' || timeline === 'within_1_month') points += 2;
  else if (timeline === 'within_3_months') points += 1;
  if (budget) points += 1;
  if (s.requirements) points += 1;
  points -= state.objections.length;
  const leadTemperature = intent === 'do_not_contact' || intent === 'not_interested' ? 'cold' : points >= 4 ? 'hot' : points >= 2 ? 'warm' : 'cold';

  const parts: string[] = [];
  if (intent === 'do_not_contact') parts.push('Caller asked not to be contacted again.');
  else if (intent === 'not_interested') parts.push('Caller is not interested.');
  else {
    const want = s.requirements ? `is looking for ${s.requirements}` : 'spoke with the agent';
    parts.push(`Caller ${want}${s.location ? ` in ${s.location}` : ''}${budget ? ` with a budget of ${money(budget)}` : ''}.`);
    if (timeline !== 'unknown') parts.push(`Timeline: ${PURCHASE_TIMELINE_LABELS[timeline].toLowerCase()}.`);
    if (s.appointmentInterest) parts.push(`Wants an appointment${s.callbackTime ? ` (${s.callbackTime})` : ''}.`);
    else if (s.callbackTime) parts.push(`Asked for a callback ${s.callbackTime}.`);
  }
  if (state.objections.length) parts.push(`Objections: ${state.objections.join(', ').toLowerCase()}.`);
  if (state.unanswered.length) parts.push(`${state.unanswered.length} question(s) need a follow-up from the team.`);
  if (state.handoffRequested) parts.push(config.handoff.enabled ? 'Transferred to a human.' : 'Asked for a human; callback needed.');
  const answered = config.qualificationQuestions.filter((q) => q.key in state.answers).length;
  if (config.qualificationQuestions.length) parts.push(`Answered ${answered} of ${config.qualificationQuestions.length} qualification questions.`);

  return {
    intent,
    budget,
    location: s.location ?? null,
    requirements: s.requirements ?? null,
    timeline,
    objections: state.objections,
    appointmentInterest: s.appointmentInterest ?? null,
    qualificationAnswers: state.answers,
    callbackTime: s.callbackTime ?? null,
    nextAction,
    leadTemperature,
    summary: parts.join(' '),
    unansweredQuestions: state.unanswered,
    handoffRequested: state.handoffRequested,
  };
}
