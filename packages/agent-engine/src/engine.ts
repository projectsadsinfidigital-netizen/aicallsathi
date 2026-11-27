/**
 * MOCK conversation engine (Phase 4). Deterministic and rule-based — it simulates
 * how a configured agent runs a call so customers can test configuration before
 * any real AI/voice provider is connected. It follows the same guardrails a real
 * model will be held to: disclose AI (and recording) up front, answer only from
 * approved FAQs/knowledge, never invent prices/availability/policies/promises,
 * respect opt-outs, and hand off to a human when asked.
 */
import type { AgentConfig, QualificationQuestion, TranscriptTurn } from '@voxlead/shared-types';
import { findAnswer, isSensitiveTopic, looksLikeQuestion, type KnowledgeChunk } from './knowledge.js';
import { extractObjections, extractSlots, parseAmount, parseChoice, parseYesNo, type Slots } from './slots.js';

export interface EngineState {
  ended: boolean;
  endedReason: 'completed' | 'do_not_contact' | 'not_interested' | 'handoff' | 'time_limit' | null;
  /** Question key currently awaiting an answer ('__appointment', '__appointment_time' are internal). */
  pending: string | null;
  answers: Record<string, string | number | boolean>;
  slots: Slots;
  objections: string[];
  unanswered: string[];
  questionsAsked: number;
  callerTurns: number;
  intent: 'interested' | 'not_interested' | 'do_not_contact' | 'unknown';
  handoffRequested: boolean;
}

/** Rough pacing for the simulated call clock: one exchange ≈ 20 seconds. */
export const SECONDS_PER_EXCHANGE = 20;

const DEFAULT_HANDOFF_TRIGGERS = ['human', 'real person', 'representative', 'agent', 'manager', 'executive', 'speak to someone', 'talk to someone'];
const DNC = /\b(don'?t|do not|stop|never)\s+(call|calling|contact|contacting|message|messaging|phone|phoning|ring|ringing)\b|\bremove (my|this) number\b|\bunsubscribe\b|\bdo not disturb\b|\bdnd\b/i;
const NOT_INTERESTED = /\b(not interested|no thanks|no thank you|not looking|don'?t need)\b/i;

function say(text: string, basis: string, at: string): TranscriptTurn {
  return { role: 'agent', text, at, basis };
}

function initialState(): EngineState {
  return {
    ended: false,
    endedReason: null,
    pending: null,
    answers: {},
    slots: {},
    objections: [],
    unanswered: [],
    questionsAsked: 0,
    callerTurns: 0,
    intent: 'unknown',
    handoffRequested: false,
  };
}

function nextQuestion(config: AgentConfig, state: EngineState): QualificationQuestion | undefined {
  const open = config.qualificationQuestions.filter((q) => !(q.key in state.answers) && !(q.target && slotFilled(state.slots, q.target)));
  return open.find((q) => q.required) ?? open[0];
}

function slotFilled(slots: Slots, target: QualificationQuestion['target']): boolean {
  switch (target) {
    case 'budget':
      return !!slots.budget;
    case 'location':
      return !!slots.location;
    case 'timeline':
      return !!slots.timeline && slots.timeline !== 'unknown';
    case 'appointment_interest':
      return slots.appointmentInterest !== undefined;
    case 'name':
      return !!slots.name;
    case 'email':
      return !!slots.email;
    case 'requirements':
      return !!slots.requirements;
    default:
      return false;
  }
}

function questionText(q: QualificationQuestion): string {
  return q.type === 'choice' && q.options.length ? `${q.question} (${q.options.join(' / ')})` : q.question;
}

function close(config: AgentConfig, state: EngineState, reason: EngineState['endedReason'], at: string, text?: string): TranscriptTurn[] {
  state.ended = true;
  state.endedReason = reason;
  state.pending = null;
  return [say(text ?? (config.closingMessage.trim() || 'Thank you for your time. Goodbye!'), `close:${reason}`, at)];
}

/** Applies a typed answer to the pending qualification question. Returns false if it could not be understood. */
function applyAnswer(q: QualificationQuestion, text: string, state: EngineState): boolean {
  let value: string | number | boolean | undefined;
  if (q.type === 'yes_no') value = parseYesNo(text);
  else if (q.type === 'number') value = parseAmount(text) ?? undefined;
  else if (q.type === 'choice') value = parseChoice(text, q.options);
  else value = text.trim().slice(0, 300) || undefined;
  if (value === undefined) return false;
  state.answers[q.key] = value;
  switch (q.target) {
    case 'budget':
      if (typeof value === 'number') state.slots.budget ??= { amount: value, currency: null, raw: text.trim() };
      else state.slots.budget ??= extractSlots(text).budget;
      break;
    case 'location':
      state.slots.location ??= String(value);
      break;
    case 'requirements':
      state.slots.requirements ??= String(value);
      break;
    case 'appointment_interest':
      if (typeof value === 'boolean') state.slots.appointmentInterest = value;
      break;
    case 'name':
      state.slots.name ??= String(value);
      break;
    case 'email':
      state.slots.email ??= String(value).toLowerCase();
      break;
    case 'timeline':
      state.slots.timeline ??= extractSlots(text).timeline ?? 'unknown';
      break;
  }
  return true;
}

function askNext(config: AgentConfig, state: EngineState, at: string): TranscriptTurn[] {
  const q = nextQuestion(config, state);
  if (q) {
    state.pending = q.key;
    state.questionsAsked++;
    return [say(questionText(q), `question:${q.key}`, at)];
  }
  if (config.appointments.enabled && state.slots.appointmentInterest === undefined && state.intent !== 'not_interested') {
    state.pending = '__appointment';
    return [say(`Would you like to schedule a ${config.appointments.durationMinutes}-minute appointment with our team?`, 'appointment:offer', at)];
  }
  return close(config, state, 'completed', at);
}

export function startConversation(config: AgentConfig, at = new Date().toISOString()): { turns: TranscriptTurn[]; state: EngineState } {
  const state = initialState();
  const opening = [config.greeting.trim(), config.disclosures.aiDisclosure.trim(), config.disclosures.recordingEnabled ? config.disclosures.recordingDisclosure.trim() : '']
    .filter(Boolean)
    .join(' ');
  const turns: TranscriptTurn[] = [say(opening || 'Hello!', 'greeting+disclosures', at)];
  turns.push(...askNext(config, state, at));
  return { turns, state };
}

export function replyTo(
  config: AgentConfig,
  knowledge: KnowledgeChunk[],
  previous: EngineState,
  callerText: string,
  at = new Date().toISOString(),
): { turns: TranscriptTurn[]; state: EngineState } {
  const state: EngineState = JSON.parse(JSON.stringify(previous)) as EngineState;
  if (state.ended) return { turns: [{ role: 'system', text: 'The conversation has ended.', at }], state };
  state.callerTurns++;
  const text = callerText.trim();

  // Always learn what the caller volunteered.
  const found = extractSlots(text);
  for (const [k, v] of Object.entries(found) as Array<[keyof Slots, never]>) {
    if (k === 'appointmentInterest' || state.slots[k] === undefined) (state.slots as Record<string, unknown>)[k] = v;
  }
  for (const o of extractObjections(text)) if (!state.objections.includes(o)) state.objections.push(o);

  // 1. Opt-out always wins.
  if (DNC.test(text)) {
    state.intent = 'do_not_contact';
    return { turns: close(config, state, 'do_not_contact', at, "Understood. We won't contact you again. Sorry for the disturbance — goodbye."), state };
  }
  // 2. Human handoff.
  const triggers = [...DEFAULT_HANDOFF_TRIGGERS, ...config.handoff.triggers].map((t) => t.toLowerCase());
  if (triggers.some((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) && /\b(talk|speak|connect|transfer|call|want|need)\b/i.test(text)) {
    state.handoffRequested = true;
    if (config.handoff.enabled) {
      return { turns: close(config, state, 'handoff', at, config.handoff.message.trim() || 'Let me connect you with a member of our team.'), state };
    }
    return {
      turns: [say("I can't transfer this call right now, but I'll make sure a member of our team calls you back.", 'handoff:unavailable', at), ...askNext(config, state, at)],
      state,
    };
  }
  // 3. Not interested.
  if (NOT_INTERESTED.test(text) && state.pending !== '__appointment') {
    state.intent = 'not_interested';
    return { turns: close(config, state, 'not_interested', at, `No problem at all. ${config.closingMessage.trim() || 'Thank you for your time.'}`), state };
  }

  const turns: TranscriptTurn[] = [];

  // 4. Questions are answered only from approved knowledge.
  if (looksLikeQuestion(text)) {
    const hit = findAnswer(knowledge, text);
    if (hit) {
      turns.push(say(hit.chunk.answer, hit.chunk.source === 'faq' ? `faq:${hit.chunk.title}` : `knowledge:${hit.chunk.title}`, at));
    } else {
      state.unanswered.push(text.slice(0, 200));
      turns.push(
        say(
          isSensitiveTopic(text)
            ? "I don't want to give you incorrect information about that. I've noted your question, and our team will confirm the exact details with you."
            : "I don't have that information right now. I've noted your question so our team can follow up with you.",
          'guardrail:no_approved_answer',
          at,
        ),
      );
    }
    const pendingQ = config.qualificationQuestions.find((q) => q.key === state.pending);
    if (pendingQ) {
      turns.push(say(`Coming back to my question — ${questionText(pendingQ)}`, `question:${pendingQ.key}`, at));
      return finish();
    }
  } else if (state.pending === '__appointment') {
    const yes = parseYesNo(text) ?? found.appointmentInterest;
    if (yes === undefined) {
      turns.push(say('Sorry, would you like to book an appointment — yes or no?', 'appointment:reask', at));
      return finish();
    }
    state.slots.appointmentInterest = yes;
    if (yes) {
      state.intent = 'interested';
      state.pending = '__appointment_time';
      turns.push(say('Great. What day and time works best for you?', 'appointment:time', at));
      return finish();
    }
    state.pending = null;
  } else if (state.pending === '__appointment_time') {
    state.slots.callbackTime ??= found.callbackTime ?? text.slice(0, 100);
    state.pending = null;
    turns.push(say(`Thank you. I've noted ${state.slots.callbackTime}. Our team will confirm the appointment with you.`, 'appointment:noted', at));
  } else if (state.pending) {
    const q = config.qualificationQuestions.find((x) => x.key === state.pending);
    if (q && !applyAnswer(q, text, state)) {
      const hint = q.type === 'yes_no' ? ' (yes or no)' : q.type === 'number' ? ' (a number is fine)' : q.type === 'choice' ? ` (${q.options.join(' / ')})` : '';
      turns.push(say(`Sorry, I didn't catch that.${hint ? ` ${q.question}${hint}` : ` ${q.question}`}`, `question:${q.key}:reask`, at));
      return finish();
    }
  }

  if (state.slots.appointmentInterest || state.slots.budget || (state.slots.timeline && state.slots.timeline !== 'unknown')) {
    if (state.intent === 'unknown') state.intent = 'interested';
  }

  // 5. Time limit.
  if ((state.callerTurns + 1) * SECONDS_PER_EXCHANGE >= config.maxCallDurationSeconds) {
    turns.push(...close(config, state, 'time_limit', at));
    return finish();
  }
  turns.push(...askNext(config, state, at));
  return finish();

  function finish() {
    return { turns, state };
  }
}
