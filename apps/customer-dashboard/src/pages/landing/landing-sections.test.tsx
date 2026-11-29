import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTrailer, TRAILER_SCRIPT, TRAILER_SCRIPTS } from './AiTrailer';
import { DEFAULT_INPUTS, estimateGrowth, GrowthCalculator } from './GrowthCalculator';
import { speak, speakable } from './voice';
import { WORKFLOW_STEP_MS, WORKFLOW_STEPS, WorkflowStory } from './WorkflowStory';

/** A fake speechSynthesis that records utterances; call `finish()` to end the current one. */
function fakeSpeech() {
  const spoken: Array<{ text: string; pitch: number; lang: string }> = [];
  let current: { onend?: () => void } | null = null;
  class Utterance {
    text: string;
    pitch = 1;
    rate = 1;
    lang = '';
    voice: unknown = null;
    onend?: () => void;
    onerror?: () => void;
    constructor(t: string) {
      this.text = t;
    }
  }
  const synth = {
    getVoices: () => [{ name: 'Google English India', lang: 'en-IN' }, { name: 'Other', lang: 'en-GB' }],
    speak: (u: Utterance) => {
      spoken.push({ text: u.text, pitch: u.pitch, lang: u.lang });
      current = u;
    },
    cancel: vi.fn(),
  };
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  return { spoken, synth, finish: () => act(() => current?.onend?.()) };
}
const motion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // @ts-expect-error test cleanup
  delete window.speechSynthesis;
});

describe('voice', () => {
  it('reads symbols naturally and gives the agent and lead different pitch', () => {
    expect(speakable('₹80 lakh · 0–3 months')).toBe('rupees 80 lakh , 0 to 3 months');
    const s = fakeSpeech();
    const end = vi.fn();
    speak('Hello', 'agent', end);
    speak('Hi', 'lead', () => {});
    expect(s.spoken.map((x) => x.pitch)).toEqual([1.08, 0.92]);
    expect(s.synth.cancel).toHaveBeenCalled();
  });

  it('still finishes if the browser never fires "end"', () => {
    fakeSpeech();
    const end = vi.fn();
    speak('Hello there', 'agent', end);
    vi.advanceTimersByTime(2500 + 11 * 90);
    expect(end).toHaveBeenCalledTimes(1);
  });
});

describe('AiTrailer with sound', () => {
  it('speaks each line and moves on only when it finishes', () => {
    motion(false);
    const s = fakeSpeech();
    render(<AiTrailer />);
    act(() => screen.getByRole('button', { name: /Play with sound/ }).click());
    act(() => void vi.advanceTimersByTime(600));
    // Hinglish by default, spoken with a Hindi (India) voice.
    expect(s.spoken.at(-1)!.text).toContain('Adsinfi Digital Marketing से');
    expect(s.spoken.at(-1)!.lang).toBe('hi-IN');
    // Without "end", the fixed timer does not advance the call.
    act(() => void vi.advanceTimersByTime(2200));
    expect(screen.queryByText('हाँ, बोलिए।')).not.toBeInTheDocument();
    s.finish();
    act(() => void vi.advanceTimersByTime(350));
    expect(screen.getByText('हाँ, बोलिए।')).toBeInTheDocument();
    expect(s.spoken.at(-1)!.text).toBe('हाँ, बोलिए।');
    expect(screen.getByRole('button', { name: /Sound on/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('speaks the last line too, and only then ends the call', () => {
    motion(false);
    const s = fakeSpeech();
    render(<AiTrailer />);
    act(() => screen.getByRole('button', { name: 'हिन्दी' }).click());
    act(() => screen.getByRole('button', { name: /Play with sound/ }).click());
    act(() => void vi.advanceTimersByTime(600));
    const hindi = TRAILER_SCRIPTS.hi;
    for (let n = 0; n < hindi.length - 1; n++) {
      s.finish();
      act(() => void vi.advanceTimersByTime(350));
    }
    expect(s.spoken.at(-1)!.text).toBe(hindi.at(-1)!.text);
    expect(s.spoken.at(-1)!.text).toContain('बानेर साइट पर');
    expect(screen.queryByText('Completed')).not.toBeInTheDocument();
    s.finish();
    act(() => void vi.advanceTimersByTime(350));
    expect(screen.getByText('Completed')).toBeInTheDocument();
  });

  it('hides the sound button when the browser cannot speak', () => {
    motion(false);
    render(<AiTrailer />);
    expect(screen.queryByRole('button', { name: /Play with sound/ })).not.toBeInTheDocument();
    expect(TRAILER_SCRIPT.length).toBeGreaterThan(0);
  });
});

describe('WorkflowStory', () => {
  it('walks through the steps automatically and jumps to a clicked step', () => {
    motion(false);
    render(<WorkflowStory />);
    const title = () => screen.getByTestId('workflow-title').textContent;
    expect(title()).toBe(WORKFLOW_STEPS[0]!.title);
    act(() => void vi.advanceTimersByTime(WORKFLOW_STEP_MS));
    expect(title()).toBe(WORKFLOW_STEPS[1]!.title);
    act(() => screen.getByRole('button', { name: /WhatsApp confirmation/ }).click());
    expect(title()).toBe('WhatsApp confirmation');
    expect(screen.getByText(/Step 6 of 8/)).toBeInTheDocument();
  });
});

describe('growth estimate', () => {
  it('computes extra reach, customers, revenue and team time from the inputs', () => {
    expect(estimateGrowth(DEFAULT_INPUTS)).toEqual({ extraReached: 300, extraDeals: 9, extraRevenue: 450_000, hoursSaved: 93, costSaved: 28_000 });
    // AI reach below today's reach never produces negative growth.
    expect(estimateGrowth({ ...DEFAULT_INPUTS, aiReach: 20 }).extraReached).toBe(0);
  });

  it('updates the results when a slider moves', () => {
    render(<GrowthCalculator />);
    fireEvent.change(screen.getByLabelText('New leads per month'), { target: { value: '2000' } });
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('result-More leads reached')).toHaveTextContent('600');
    expect(screen.getByText(/not a guarantee/)).toBeInTheDocument();
  });
});
