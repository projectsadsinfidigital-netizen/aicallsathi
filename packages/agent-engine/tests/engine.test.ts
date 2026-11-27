import type { AgentConfig } from '@voxlead/shared-types';
import { agentConfigSchema, publishProblems } from '@voxlead/validation';
import { describe, expect, it } from 'vitest';
import {
  AGENT_TEMPLATES,
  buildExtraction,
  buildKnowledge,
  compileSystemPrompt,
  extractBudget,
  extractCallbackTime,
  extractLocation,
  extractTimeline,
  findAnswer,
  getTemplate,
  personalize,
  replyTo,
  startConversation,
  type EngineState,
} from '../src/index.js';

const realEstate = personalize(getTemplate('real_estate')!.config, 'Skyline Homes');
const docs = [
  {
    title: 'Skyline Heights project',
    content: 'Skyline Heights is in Baner, Pune. It has 2BHK and 3BHK apartments.\n\nThe sales office is open from 10am to 7pm, Monday to Saturday.',
  },
];
const knowledge = buildKnowledge(
  { faqs: [...realEstate.faqs, { question: 'Is parking included?', answer: 'Yes, every apartment includes one covered parking space.' }] },
  docs,
);

function converse(config: AgentConfig, lines: string[]) {
  let { turns, state } = startConversation(config);
  const all = [...turns];
  for (const line of lines) {
    all.push({ role: 'caller', text: line, at: '' });
    const r = replyTo(config, knowledge, state, line);
    state = r.state;
    all.push(...r.turns);
  }
  return { transcript: all, state, extraction: buildExtraction(config, state) };
}

describe('slot extraction', () => {
  it('parses Indian and international budgets conservatively', () => {
    expect(extractBudget('my budget is around 75 lakh')).toMatchObject({ amount: 7_500_000, currency: 'INR' });
    expect(extractBudget('₹1.2 crore')).toMatchObject({ amount: 12_000_000, currency: 'INR' });
    expect(extractBudget('about $40k')).toMatchObject({ amount: 40_000, currency: 'USD' });
    expect(extractBudget('I have 2 kids')).toBeUndefined();
  });
  it('reads timelines, locations and callback times', () => {
    expect(extractTimeline('we want to buy within 3 months')).toBe('within_3_months');
    expect(extractTimeline('asap please')).toBe('immediate');
    expect(extractLocation('Something in Baner, Pune would be great')).toBe('Baner Pune');
    expect(extractLocation('call me in March')).toBeUndefined();
    expect(extractCallbackTime('call me back tomorrow at 5 pm')).toBe('tomorrow at 5 pm');
  });
});

describe('knowledge retrieval', () => {
  it('finds FAQ and document answers, and refuses unrelated questions', () => {
    expect(findAnswer(knowledge, 'Is parking included?')?.chunk.answer).toContain('covered parking');
    expect(findAnswer(knowledge, 'What are the sales office timings?')?.chunk.answer).toContain('10am to 7pm');
    expect(findAnswer(knowledge, 'Do you have a swimming pool?')).toBeNull();
  });
  it('does not answer price questions with knowledge that merely mentions the product', () => {
    expect(findAnswer(knowledge, 'What is the price of a 3BHK?')).toBeNull();
    const priced = buildKnowledge({ faqs: [] }, [{ title: 'Pricing', content: 'A 3BHK at Skyline Heights costs ₹1.4 crore onwards.' }]);
    expect(findAnswer(priced, 'What is the price of a 3BHK?')?.chunk.answer).toContain('₹1.4 crore');
  });
});

describe('mock conversation engine', () => {
  it('opens with the greeting, AI disclosure and recording disclosure, then asks the first question', () => {
    const { turns } = startConversation(realEstate);
    expect(turns[0]!.text).toContain("I'm an AI assistant calling on behalf of Skyline Homes.");
    expect(turns[0]!.text).toContain('This call may be recorded');
    expect(turns[1]!.basis).toBe('question:property_type');
  });

  it('runs a full qualification and extracts structured data', () => {
    const { transcript, state, extraction } = converse(realEstate, [
      "I'm looking for a 3BHK apartment",
      'Something in Baner, Pune',
      'around 1.5 crore',
      'within a month',
      'yes',
      'yes please',
      'tomorrow at 11 am',
    ]);
    expect(state.ended).toBe(true);
    expect(extraction).toMatchObject({
      intent: 'interested',
      location: 'Baner Pune',
      budget: { amount: 15_000_000, currency: 'INR' },
      timeline: 'within_1_month',
      appointmentInterest: true,
      callbackTime: 'tomorrow at 11 am',
      nextAction: 'book_appointment',
      leadTemperature: 'hot',
    });
    expect(extraction.qualificationAnswers).toMatchObject({ home_loan: true });
    expect(extraction.summary).toContain('Wants an appointment');
    expect(transcript.at(-1)!.text).toBe(realEstate.closingMessage);
  });

  it('skips questions the caller already answered unprompted', () => {
    const { transcript } = converse(realEstate, ['I want a 2BHK in Kothrud with a budget of 80 lakh, buying in 3 months']);
    const asked = transcript.filter((t) => t.basis?.startsWith('question:')).map((t) => t.basis);
    expect(asked).not.toContain('question:location');
    expect(asked).not.toContain('question:budget');
    expect(asked).not.toContain('question:timeline');
  });

  it('answers only from approved knowledge and never invents prices', () => {
    const { transcript, extraction } = converse(realEstate, ['Is parking included?', 'What is the price per square foot?', 'Do you have a gym?']);
    const agent = transcript.filter((t) => t.role === 'agent').map((t) => t.text);
    expect(agent).toContain('Yes, every apartment includes one covered parking space.');
    expect(agent.some((t) => t.includes("I don't want to give you incorrect information"))).toBe(true);
    expect(agent.join(' ')).not.toMatch(/₹|rs\.?\s*\d|per square foot is/i);
    expect(extraction.unansweredQuestions).toEqual(['What is the price per square foot?', 'Do you have a gym?']);
    expect(extraction.nextAction).toBe('send_information');
  });

  it('respects opt-outs immediately', () => {
    const { state, extraction, transcript } = converse(realEstate, ['Please do not call me again']);
    expect(state.ended).toBe(true);
    expect(extraction).toMatchObject({ intent: 'do_not_contact', nextAction: 'do_not_contact', leadTemperature: 'cold' });
    expect(transcript.at(-1)!.text).toContain("won't contact you again");
  });

  it('hands off to a human when asked (and promises a callback when handoff is off)', () => {
    expect(converse(realEstate, ['Can I speak to a real person?']).extraction).toMatchObject({ handoffRequested: true, nextAction: 'human_handoff' });
    const noHandoff = { ...realEstate, handoff: { ...realEstate.handoff, enabled: false } };
    const r = converse(noHandoff, ['I want to talk to a manager']);
    expect(r.state.ended).toBe(false);
    expect(r.transcript.some((t) => t.basis === 'handoff:unavailable')).toBe(true);
  });

  it('records objections and lowers the temperature', () => {
    const { extraction } = converse(realEstate, ['a 2BHK', 'Wakad', 'that sounds too expensive, I need to think about it']);
    expect(extraction.objections).toEqual(expect.arrayContaining(['Price', 'Needs time / consultation']));
    expect(extraction.leadTemperature).not.toBe('hot');
  });

  it('re-asks typed questions it could not understand', () => {
    const cfg = agentConfigSchema.parse({
      greeting: 'Hi',
      qualificationQuestions: [{ key: 'members', question: 'How many people?', type: 'number' }],
    });
    let { state } = startConversation(cfg);
    const r = replyTo(cfg, [], state, 'not sure');
    expect(r.turns[0]!.basis).toBe('question:members:reask');
    state = replyTo(cfg, [], r.state, 'four, actually 4').state as EngineState;
    expect(state.answers.members).toBe(4);
  });

  it('ends at the maximum call duration', () => {
    const cfg = { ...realEstate, maxCallDurationSeconds: 60 };
    const { state } = converse(cfg, ['hmm', 'ok', 'well']);
    expect(state.ended).toBe(true);
    expect(state.endedReason).toBe('time_limit');
  });

  it('ignores input after the call ended', () => {
    const { state } = converse(realEstate, ['stop calling me']);
    expect(replyTo(realEstate, knowledge, state, 'hello?').turns[0]!.role).toBe('system');
  });
});

describe('templates and prompt', () => {
  it('ships 9 valid templates with no business facts and the required disclosures', () => {
    expect(AGENT_TEMPLATES.map((t) => t.key)).toEqual([
      'real_estate', 'gym_fitness', 'education', 'automobile', 'insurance', 'appointment_booking', 'customer_support', 'sales_qualification', 'renewal_reminders',
    ]);
    for (const t of AGENT_TEMPLATES) {
      const c = personalize(t.config, 'Acme');
      expect(publishProblems(c), t.key).toEqual([]);
      expect(JSON.stringify(c.faqs)).not.toMatch(/₹|\$\d|\d+%|discount/i);
    }
  });

  it('compiles a system prompt with non-negotiable guardrails last', () => {
    const prompt = compileSystemPrompt({ name: 'Skyline', industry: 'Real estate', purpose: 'Qualify buyers' }, realEstate, docs);
    expect(prompt).toContain('APPROVED KNOWLEDGE');
    expect(prompt).toContain('Skyline Heights is in Baner');
    expect(prompt.lastIndexOf('NON-NEGOTIABLE RULES')).toBeGreaterThan(prompt.indexOf('APPROVED KNOWLEDGE'));
    expect(prompt).toMatch(/Never invent or estimate prices/);
  });

  it('flags configs that are not ready to publish', () => {
    const c = agentConfigSchema.parse({ disclosures: { recordingEnabled: true } });
    expect(publishProblems(c)).toEqual(expect.arrayContaining(['Add a greeting.', expect.stringContaining('AI disclosure'), expect.stringContaining('recording disclosure')]));
  });
});
