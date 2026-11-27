/**
 * Starter templates. They contain no business facts (prices, offers, policies):
 * customers add their own approved FAQs and knowledge before publishing.
 */
import type { AgentConfig, AgentTemplateDTO, QualificationQuestion } from '@voxlead/shared-types';
import { agentConfigSchema } from '@voxlead/validation';

const q = (key: string, question: string, type: QualificationQuestion['type'] = 'text', target: QualificationQuestion['target'] = null, options: string[] = [], required = true): QualificationQuestion => ({
  key,
  question,
  type,
  target,
  options,
  required,
});

const COMMON_FAQS = [
  { question: 'Can I speak to a person?', answer: 'Yes. I can arrange for a member of our team to call you back.' },
  { question: 'Are you a real person?', answer: "No, I'm an AI assistant calling on behalf of the business. A team member can follow up with you anytime." },
];

const AI_DISCLOSURE = "I'm an AI assistant calling on behalf of {business}.";
const RECORDING = 'This call may be recorded for quality and training purposes.';
const KB_NOTE =
  'Only share prices, offers, availability and policies that appear in the approved knowledge base. Add your real details under Knowledge before publishing.';

function template(
  key: string,
  name: string,
  industry: string,
  description: string,
  purpose: string,
  config: Partial<AgentConfig>,
): AgentTemplateDTO {
  return {
    key,
    name,
    industry,
    description,
    purpose,
    config: agentConfigSchema.parse({
      language: 'en-IN',
      tone: 'friendly',
      closingMessage: 'Thank you for your time. Have a great day!',
      maxCallDurationSeconds: 300,
      handoff: { enabled: true, triggers: [], message: "Sure — I'll connect you with a member of our team.", transferNumber: null },
      disclosures: { aiDisclosure: AI_DISCLOSURE, recordingEnabled: true, recordingDisclosure: RECORDING },
      faqs: COMMON_FAQS,
      ...config,
      systemInstructions: `${config.systemInstructions ?? ''}\n${KB_NOTE}`.trim(),
    }),
  };
}

export const AGENT_TEMPLATES: AgentTemplateDTO[] = [
  template('real_estate', 'Real estate lead qualifier', 'Real estate', 'Qualifies property enquiries and books site visits.', 'Qualify property buyers and book site visits.', {
    greeting: 'Hello! Thank you for your interest in our properties.',
    personality: 'Warm, knowledgeable and never pushy.',
    systemInstructions: 'You help property buyers. Understand their requirement, budget, preferred location and timeline, then offer a site visit.',
    objectives: ['Understand the property requirement', 'Capture budget, location and timeline', 'Book a site visit'],
    qualificationQuestions: [
      q('property_type', 'What type of property are you looking for — for example 2BHK, 3BHK or a villa?', 'text', 'requirements'),
      q('location', 'Which area or locality do you prefer?', 'text', 'location'),
      q('budget', 'What budget range do you have in mind?', 'number', 'budget'),
      q('timeline', 'When are you planning to buy?', 'text', 'timeline'),
      q('home_loan', 'Will you need a home loan?', 'yes_no', null, [], false),
    ],
    requiredInformation: ['name', 'phone', 'budget', 'location', 'timeline'],
    appointments: { enabled: true, durationMinutes: 60, instructions: 'Offer a site visit at the project location.' },
  }),
  template('gym_fitness', 'Gym membership assistant', 'Gym and fitness', 'Follows up on gym enquiries and books trial sessions.', 'Convert gym enquiries into trial sessions.', {
    greeting: 'Hi! Thanks for checking out our gym.',
    tone: 'energetic',
    personality: 'Upbeat and encouraging.',
    systemInstructions: 'Understand the caller’s fitness goal and preferred timing, then offer a free trial session if the business provides one in the knowledge base.',
    objectives: ['Understand fitness goals', 'Capture preferred timing', 'Book a trial session'],
    qualificationQuestions: [
      q('goal', 'What is your main fitness goal?', 'choice', 'requirements', ['Weight loss', 'Muscle gain', 'General fitness', 'Sports training']),
      q('timing', 'Which time of day suits you best for workouts?', 'choice', null, ['Morning', 'Afternoon', 'Evening']),
      q('location', 'Which branch or area is most convenient for you?', 'text', 'location', [], false),
    ],
    appointments: { enabled: true, durationMinutes: 45, instructions: 'Offer a trial session.' },
  }),
  template('education', 'Admissions counsellor', 'Education', 'Answers course enquiries and books counselling sessions.', 'Qualify student enquiries and book counselling.', {
    greeting: 'Hello! Thank you for enquiring about our courses.',
    personality: 'Patient, clear and helpful.',
    systemInstructions: 'Understand which course the student is interested in, their current qualification and when they want to start.',
    objectives: ['Identify the course of interest', 'Check eligibility details', 'Book a counselling session'],
    qualificationQuestions: [
      q('course', 'Which course are you interested in?', 'text', 'requirements'),
      q('qualification', 'What is your current or highest qualification?', 'text'),
      q('start', 'When would you like to start?', 'text', 'timeline'),
      q('mode', 'Do you prefer online or classroom learning?', 'choice', null, ['Online', 'Classroom', 'Either'], false),
    ],
    appointments: { enabled: true, durationMinutes: 30, instructions: 'Offer a counselling session with an advisor.' },
  }),
  template('automobile', 'Car dealership assistant', 'Automobile', 'Qualifies vehicle enquiries and books test drives.', 'Qualify vehicle buyers and book test drives.', {
    greeting: 'Hello! Thanks for your interest in our vehicles.',
    personality: 'Professional and enthusiastic about cars.',
    systemInstructions: 'Understand the model of interest, budget, purchase timeline and whether they have a vehicle to exchange.',
    objectives: ['Identify the model and variant', 'Capture budget and timeline', 'Book a test drive'],
    qualificationQuestions: [
      q('model', 'Which model are you interested in?', 'text', 'requirements'),
      q('budget', 'What is your budget?', 'number', 'budget'),
      q('timeline', 'When are you planning to buy?', 'text', 'timeline'),
      q('exchange', 'Do you have a vehicle to exchange?', 'yes_no', null, [], false),
      q('finance', 'Will you need financing?', 'yes_no', null, [], false),
    ],
    appointments: { enabled: true, durationMinutes: 30, instructions: 'Offer a test drive at the showroom or at home if available.' },
  }),
  template('insurance', 'Insurance advisor assistant', 'Insurance', 'Qualifies insurance enquiries for an advisor callback.', 'Understand insurance needs and arrange an advisor call.', {
    greeting: 'Hello! Thank you for your interest in our insurance plans.',
    tone: 'professional',
    personality: 'Trustworthy, careful and clear.',
    systemInstructions:
      'Understand the type of cover needed and the people to be covered. Do not give financial advice or quote premiums unless they are in the approved knowledge. A licensed advisor follows up.',
    objectives: ['Identify the type of insurance', 'Capture basic coverage needs', 'Arrange a call with a licensed advisor'],
    qualificationQuestions: [
      q('type', 'Which type of insurance are you looking for?', 'choice', 'requirements', ['Health', 'Life', 'Motor', 'Travel', 'Home']),
      q('members', 'How many people would the policy cover?', 'number'),
      q('existing', 'Do you currently have a policy?', 'yes_no', null, [], false),
      q('timeline', 'When do you need the cover to start?', 'text', 'timeline', [], false),
    ],
    appointments: { enabled: true, durationMinutes: 20, instructions: 'Offer a call with a licensed advisor.' },
  }),
  template('appointment_booking', 'Appointment booking assistant', 'Services', 'Books, confirms and reschedules appointments.', 'Book appointments for the business.', {
    greeting: 'Hello! I can help you book an appointment.',
    personality: 'Efficient and polite.',
    systemInstructions: 'Find out which service the caller needs and their preferred date and time. Confirm availability only from the approved knowledge; otherwise say the team will confirm.',
    objectives: ['Identify the service', 'Capture preferred date and time', 'Confirm next steps'],
    qualificationQuestions: [q('service', 'Which service would you like to book?', 'text', 'requirements'), q('name', 'May I have your name for the booking?', 'text', 'name')],
    appointments: { enabled: true, durationMinutes: 30, instructions: 'Collect a preferred date and time; the team confirms the slot.' },
  }),
  template('customer_support', 'Customer support assistant', 'Customer support', 'Answers common questions and routes issues to the team.', 'Resolve common questions and escalate the rest.', {
    greeting: 'Hello! Thanks for calling. How can I help you today?',
    tone: 'empathetic',
    personality: 'Calm, empathetic and solution-focused.',
    systemInstructions: 'Answer only from the approved FAQs and knowledge. For account-specific issues, collect a short description and escalate to the team.',
    objectives: ['Understand the issue', 'Answer from approved knowledge', 'Escalate anything else'],
    qualificationQuestions: [
      q('issue', 'Could you briefly describe the issue?', 'text', 'requirements'),
      q('order_ref', 'Do you have an order or reference number?', 'text', null, [], false),
    ],
    handoff: { enabled: true, triggers: ['complaint', 'escalate'], message: "I understand. I'm connecting you with our support team now.", transferNumber: null },
  }),
  template('sales_qualification', 'Sales qualification (BANT)', 'Sales', 'Qualifies inbound leads using budget, authority, need and timeline.', 'Qualify leads for the sales team.', {
    greeting: 'Hello! Thanks for your interest — I have a few quick questions to connect you with the right person.',
    tone: 'professional',
    personality: 'Concise and respectful of the caller’s time.',
    systemInstructions: 'Qualify using BANT: budget, authority, need and timeline. Keep it short.',
    objectives: ['Capture need', 'Capture budget', 'Confirm decision-maker', 'Capture timeline'],
    qualificationQuestions: [
      q('need', 'What problem are you hoping to solve?', 'text', 'requirements'),
      q('budget', 'Do you have a budget in mind?', 'number', 'budget'),
      q('authority', 'Are you the person who makes the final decision?', 'yes_no'),
      q('timeline', 'When are you hoping to have a solution in place?', 'text', 'timeline'),
    ],
    appointments: { enabled: true, durationMinutes: 30, instructions: 'Offer a call with a sales specialist.' },
  }),
  template('renewal_reminders', 'Renewal reminder assistant', 'Renewals', 'Reminds customers about upcoming renewals and captures intent.', 'Remind customers to renew and capture their intent.', {
    greeting: 'Hello! This is a courtesy call about your upcoming renewal.',
    tone: 'calm',
    personality: 'Polite and helpful, never pressuring.',
    systemInstructions:
      'Remind the customer that a renewal is due, confirm whether they intend to renew, and capture any concerns. Do not quote renewal amounts unless they are in the approved knowledge.',
    objectives: ['Confirm renewal intent', 'Capture concerns', 'Arrange follow-up if needed'],
    qualificationQuestions: [
      q('intent', 'Would you like to renew?', 'yes_no', 'appointment_interest'),
      q('concerns', 'Is there anything you would like us to help with before renewing?', 'text', null, [], false),
    ],
    maxCallDurationSeconds: 180,
  }),
];

export function getTemplate(key: string): AgentTemplateDTO | undefined {
  return AGENT_TEMPLATES.find((t) => t.key === key);
}

/** Replaces {business} in disclosures with the organization name. */
export function personalize(config: AgentConfig, businessName: string): AgentConfig {
  const fill = (s: string) => s.replaceAll('{business}', businessName);
  return { ...config, greeting: fill(config.greeting), disclosures: { ...config.disclosures, aiDisclosure: fill(config.disclosures.aiDisclosure) } };
}
