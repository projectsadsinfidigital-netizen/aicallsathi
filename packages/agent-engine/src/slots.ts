/**
 * Rule-based slot extraction from caller utterances (no AI). Conservative by
 * design: when unsure, extract nothing.
 */
import type { ConversationExtraction } from '@voxlead/shared-types';

export interface Slots {
  name?: string;
  email?: string;
  budget?: { amount: number; currency: string | null; raw: string };
  location?: string;
  requirements?: string;
  timeline?: ConversationExtraction['timeline'];
  appointmentInterest?: boolean;
  callbackTime?: string;
}

const UNIT: Record<string, number> = { k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, l: 1e5, crore: 1e7, crores: 1e7, cr: 1e7, million: 1e6, mn: 1e6, m: 1e6 };

/** Parses "5,00,000", "50k", "1.2 crore", "75 lakh" → number. */
export function parseAmount(raw: string): number | null {
  const m = /([\d][\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|l|crores?|cr|million|mn|m)?\b/i.exec(raw);
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * (m[2] ? (UNIT[m[2].toLowerCase()] ?? 1) : 1));
}

export function extractBudget(text: string): Slots['budget'] | undefined {
  const re = /(₹|rs\.?|inr|\$|usd|£|€)?\s*([\d][\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|crores?|cr|million|mn)?\b/gi;
  const hasBudgetWord = /\b(budget|afford|spend|price range|around|upto|up to|within)\b/i.test(text);
  for (const m of text.matchAll(re)) {
    const [raw, cur, , unit] = m;
    if (!cur && !unit && !hasBudgetWord) continue;
    const amount = parseAmount(raw.replace(/^[^\d]+/, ''));
    if (!amount || amount < 100) continue;
    const currency = cur ? (/\$|usd/i.test(cur) ? 'USD' : /£/.test(cur) ? 'GBP' : /€/.test(cur) ? 'EUR' : 'INR') : unit && /lakh|lac|crore|cr/i.test(unit) ? 'INR' : null;
    return { amount, currency, raw: raw.trim() };
  }
  return undefined;
}

export function extractTimeline(text: string): Slots['timeline'] | undefined {
  const t = text.toLowerCase();
  if (/\b(immediately|right away|asap|urgent|this week|today|tomorrow)\b/.test(t)) return 'immediate';
  if (/\b(this month|within a month|in a month|next week|few weeks|couple of weeks|1 month|one month|next month)\b/.test(t)) return 'within_1_month';
  if (/\b(2|3|two|three) months?\b|\bcouple of months\b|\bthis quarter\b/.test(t)) return 'within_3_months';
  if (/\b(4|5|6|four|five|six) months?\b|\bhalf (a )?year\b/.test(t)) return 'within_6_months';
  if (/\b(next year|later|not sure when|just (exploring|looking|browsing)|no hurry|someday)\b/.test(t)) return 'later';
  return undefined;
}

const NOT_PLACES = new Set(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'The', 'A', 'An', 'Morning', 'Evening', 'Afternoon', 'Night', 'Budget']);

export function extractLocation(text: string): string | undefined {
  const m = /\b(?:in|at|near|around|location is|located in|area is)\s+((?:[A-Z][\p{L}-]*)(?:[ ,]+(?:[A-Z][\p{L}-]*)){0,3})/u.exec(text);
  if (!m) return undefined;
  const words = m[1]!.split(/[ ,]+/).filter((w) => w && !NOT_PLACES.has(w));
  return words.length ? words.join(' ') : undefined;
}

export function extractAppointmentInterest(text: string): boolean | undefined {
  const t = text.toLowerCase();
  const mentions = /\b(site visit|visit|appointment|meeting|meet|schedule|book|demo|test drive|trial class|come over|consultation)\b/.test(t);
  if (!mentions) return undefined;
  if (/\b(don'?t|do not|no need|not now|not interested in|no)\b[^.]*\b(visit|appointment|meeting|meet|demo|test drive|book|schedule)/.test(t)) return false;
  return true;
}

export function extractCallbackTime(text: string): string | undefined {
  const m =
    /\b(?:call (?:me )?(?:back )?)?((?:tomorrow|today|tonight|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|next week|this (?:morning|afternoon|evening))(?:\s+(?:at|around|after|before)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|(?:at|around|after)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)|in the (?:morning|afternoon|evening))\b/i.exec(text);
  return m ? m[1]!.trim() : undefined;
}

export function extractName(text: string): string | undefined {
  const m = /\b(?:my name is|this is|i am|i'm)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/.exec(text);
  return m?.[1];
}

export function extractEmail(text: string): string | undefined {
  return /[^\s@]+@[^\s@]+\.[^\s@]+/.exec(text)?.[0]?.replace(/[.,;]$/, '').toLowerCase();
}

export function extractRequirements(text: string): string | undefined {
  const m = /\b(?:looking for|interested in|need|want|searching for|require)\s+(?:an?\s+|the\s+)?([^.?!]{3,120})/i.exec(text);
  return m?.[1]?.trim();
}

const OBJECTIONS: Array<[RegExp, string]> = [
  [/\b(too expensive|costly|out of (my )?budget|can'?t afford|cheaper|high price)\b/i, 'Price'],
  [/\b(need to think|think about it|discuss with|talk to my (wife|husband|family|partner|boss)|consult)\b/i, 'Needs time / consultation'],
  [/\b(already (bought|have|using|got)|went with another|competitor)\b/i, 'Already has a solution'],
  [/\b(not now|busy|bad time|call later|maybe later)\b/i, 'Timing'],
  [/\b(scam|fraud|don'?t trust|not sure about your company)\b/i, 'Trust'],
  [/\b(too far|location is not suitable|far from)\b/i, 'Location'],
];

export function extractObjections(text: string): string[] {
  return OBJECTIONS.filter(([re]) => re.test(text)).map(([, label]) => label);
}

export function extractSlots(text: string): Slots {
  const s: Slots = {};
  const put = <K extends keyof Slots>(k: K, v: Slots[K] | undefined) => {
    if (v !== undefined) s[k] = v;
  };
  put('name', extractName(text));
  put('email', extractEmail(text));
  put('budget', extractBudget(text));
  put('location', extractLocation(text));
  put('timeline', extractTimeline(text));
  put('appointmentInterest', extractAppointmentInterest(text));
  put('callbackTime', extractCallbackTime(text));
  put('requirements', extractRequirements(text));
  return s;
}

const YES = /^(yes|yeah|yep|yup|sure|ok|okay|of course|definitely|absolutely|haan|ha|ji|ji haan|correct|right|please do|why not)\b/i;
const NO = /^(no|nope|nah|nahi|not really|never|no thanks|not interested)\b/i;

export function parseYesNo(text: string): boolean | undefined {
  const t = text.trim();
  if (YES.test(t)) return true;
  if (NO.test(t)) return false;
  return undefined;
}

export function parseChoice(text: string, options: string[]): string | undefined {
  const t = text.trim().toLowerCase();
  const byIndex = /^(\d+)$/.exec(t);
  if (byIndex) return options[Number(byIndex[1]) - 1];
  return options.find((o) => t.includes(o.toLowerCase())) ?? options.find((o) => o.toLowerCase().includes(t) && t.length >= 3);
}
