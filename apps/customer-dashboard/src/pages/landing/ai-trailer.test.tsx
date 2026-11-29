import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTrailer, STAGE_MS, TRAILER_SCRIPTS } from './AiTrailer';

const setReducedMotion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));

/** Advances one scripted step per act (each step schedules the next after re-rendering). */
const steps = (n: number) => {
  for (let i = 0; i < n; i++) act(() => void vi.advanceTimersByTime(2200));
};
/** Lets the current turn's pipeline stages play out. */
const stages = () => act(() => void vi.advanceTimersByTime(STAGE_MS * 3 + 50));
const crm = () => within(screen.getByLabelText('Lead record'));
const caption = () => screen.getByTestId('pipeline-caption').textContent;

beforeEach(() => vi.useFakeTimers());
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe('AiTrailer', { timeout: 20_000 }, () => {
  it('plays in Hinglish by default and shows how the AI captures the lead', () => {
    setReducedMotion(false);
    render(<AiTrailer />);
    expect(screen.getByRole('button', { name: 'Hinglish' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Dialing…')).toBeInTheDocument();
    expect(caption()).toMatch(/Dialing the lead/);
    expect(crm().getByLabelText('Lead score 12')).toBeInTheDocument();

    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByText(/Adsinfi Digital Marketing से — आपकी virtual assistant/)).toBeInTheDocument();
    expect(caption()).toMatch(/^Next step: Greet, disclose AI/);
    stages();
    expect(caption()).toMatch(/Speaking Hinglish in a natural Indian voice/);

    steps(3); // lead: "Baner के पास, लगभग 80 lakh तक।"
    expect(caption()).toMatch(/^Heard: “Baner के पास/);
    expect(screen.getAllByText('Baner')[0]!.tagName).toBe('MARK');
    expect(crm().queryByText('₹80 lakh')).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(STAGE_MS));
    expect(caption()).toBe('Understood: Location + budget');
    act(() => void vi.advanceTimersByTime(STAGE_MS));
    expect(caption()).toBe('Extracted:');
    expect(screen.getByText('Budget: ₹80 lakh')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(STAGE_MS));
    expect(caption()).toBe('Saved 3 fields · lead score 66');
    expect(crm().getByText('₹80 lakh')).toBeInTheDocument();
    expect(crm().getByText('Baner')).toBeInTheDocument();
    expect(crm().getAllByText('AI')).toHaveLength(3);
    expect(crm().getByText('Qualified')).toHaveAttribute('aria-current', 'step');

    steps(TRAILER_SCRIPTS.hinglish.length);
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Call ended')).toBeInTheDocument();
    expect(crm().getByText('Site visit booked · Sat 11:00')).toBeInTheDocument();
    expect(crm().getByText('Visit booked')).toHaveAttribute('aria-current', 'step');
    expect(crm().getByLabelText('Lead score 97')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: /Replay/ }).click());
    expect(screen.getByText('Dialing…')).toBeInTheDocument();
  });

  it('switches language and restarts the call', () => {
    setReducedMotion(false);
    render(<AiTrailer />);
    act(() => void vi.advanceTimersByTime(600));
    act(() => screen.getByRole('button', { name: 'English' }).click());
    expect(screen.getByText('Dialing…')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByText(/virtual assistant from Adsinfi Digital Marketing/)).toBeInTheDocument();
    expect(screen.getByText('AI agent speaking')).toBeInTheDocument();
    steps(1);
    expect(screen.getByText('Priya speaking')).toBeInTheDocument();
    expect(screen.getByText('00:02')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: 'हिन्दी' }).click());
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByText(/ऐड्सइन्फ़ी डिजिटल मार्केटिंग से/)).toBeInTheDocument();
  });

  it('can be paused', () => {
    setReducedMotion(false);
    render(<AiTrailer />);
    act(() => void vi.advanceTimersByTime(600));
    act(() => screen.getByRole('button', { name: /Pause/ }).click());
    steps(5);
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').filter((li) => li.closest('[aria-label="Demo conversation"]'))).toHaveLength(1);
  });

  it('shows the finished conversation when the visitor prefers reduced motion', () => {
    setReducedMotion(true);
    render(<AiTrailer />);
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText(/details WhatsApp पर भेज देती हूँ/)).toBeInTheDocument();
    expect(crm().getByText('Site visit booked · Sat 11:00')).toBeInTheDocument();
  });
});
