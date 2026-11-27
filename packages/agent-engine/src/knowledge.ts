/**
 * Approved-knowledge retrieval. The agent may only state facts found in the
 * organization's FAQs and knowledge documents; when nothing matches, it says so
 * instead of guessing.
 */
import type { AgentConfig } from '@voxlead/shared-types';

const STOP_WORDS = new Set(
  'a an the is are was were be been am do does did can could would should will shall may might i you we they he she it me my your our their this that these those of in on at to for from with about and or but if then so what which who whom how when where why there here any some much many have has had get got tell please know want like just also not no yes there'.split(' '),
);

export function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

export interface KnowledgeChunk {
  source: 'faq' | 'document';
  title: string;
  /** Text matched against the question. */
  matchText: string;
  /** What the agent says if this chunk answers the question. */
  answer: string;
  tokens: Set<string>;
}

export interface KnowledgeDocumentInput {
  title: string;
  content: string;
}

export function buildKnowledge(config: Pick<AgentConfig, 'faqs'>, documents: KnowledgeDocumentInput[]): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];
  for (const f of config.faqs) {
    chunks.push({ source: 'faq', title: f.question, matchText: f.question, answer: f.answer, tokens: new Set(tokenize(`${f.question} ${f.question}`)) });
  }
  for (const d of documents) {
    // Paragraphs, then sentences, capped to a speakable length.
    for (const para of d.content.split(/\n\s*\n/)) {
      const sentences = para.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]?/g) ?? [];
      let buf = '';
      for (const s of sentences) {
        if ((buf + s).length > 400 && buf) {
          chunks.push({ source: 'document', title: d.title, matchText: `${d.title} ${buf}`, answer: buf.trim(), tokens: new Set(tokenize(`${d.title} ${buf}`)) });
          buf = '';
        }
        buf += s;
      }
      if (buf.trim()) chunks.push({ source: 'document', title: d.title, matchText: `${d.title} ${buf}`, answer: buf.trim(), tokens: new Set(tokenize(`${d.title} ${buf}`)) });
    }
  }
  return chunks;
}

/**
 * Best chunk for a question, or null. Requires real overlap: at least half of
 * the question's meaningful words (and at least one), FAQs preferred on ties.
 */
export function findAnswer(chunks: KnowledgeChunk[], question: string): { chunk: KnowledgeChunk; score: number } | null {
  const q = [...new Set(tokenize(question))];
  if (!q.length) return null;
  // Price/availability/policy questions only accept knowledge that covers that topic.
  const sensitive = isSensitiveTopic(question);
  let best: { chunk: KnowledgeChunk; score: number } | null = null;
  for (const chunk of chunks) {
    if (sensitive && !isSensitiveTopic(chunk.matchText) && !/[₹$€£]\s*\d/.test(chunk.answer)) continue;
    const hits = q.filter((t) => chunk.tokens.has(t)).length;
    if (!hits) continue;
    const coverage = hits / q.length;
    if (coverage < 0.5 && hits < 3) continue;
    const score = coverage + (chunk.source === 'faq' ? 0.15 : 0) + Math.min(hits, 5) * 0.01;
    if (!best || score > best.score) best = { chunk, score };
  }
  return best;
}

const SENSITIVE = /\b(price|pricing|cost|costs|rate|rates|fee|fees|charges?|discount|offer|emi|loan|interest rate|availability|available|in stock|refund|warranty|guarantee|policy|policies|cancel+ation)\b/i;

export function isSensitiveTopic(question: string): boolean {
  return SENSITIVE.test(question);
}

export function looksLikeQuestion(text: string): boolean {
  const t = text.trim().toLowerCase();
  return t.endsWith('?') || /^(what|how|when|where|why|who|which|is|are|do|does|can|could|will|would|should|tell me|any|kya|kitna|kab|kahan)\b/.test(t);
}
