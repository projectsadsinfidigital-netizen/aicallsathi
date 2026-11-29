import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRAILER_SCRIPT } from './AiTrailer';
import { buildFrames, ORB_TIMING, VoiceAgentShowcase } from './VoiceOrb';

const setReducedMotion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
const caption = () => screen.getByTestId('orb-caption').textContent;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => vi.useFakeTimers());
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe('buildFrames', () => {
  it('adds a thinking beat before every agent reply except the opening line', () => {
    const frames = buildFrames();
    const agentLines = TRAILER_SCRIPT.filter((t) => t.who === 'agent').length;
    expect(frames.filter((f) => f.state === 'thinking')).toHaveLength(agentLines - 1);
    expect(frames[0]).toEqual({ state: 'speaking', line: 0 });
    expect(frames[1]).toEqual({ state: 'listening', line: 1 });
    expect(frames[2]).toEqual({ state: 'thinking', line: 2 });
  });
});

// The orb renders 72 animated bars; allow more time on slow machines.
describe('VoiceAgentShowcase', { timeout: 20_000 }, () => {
  it('cycles speaking → listening → thinking → speaking with live captions and captured details', () => {
    setReducedMotion(false);
    render(<VoiceAgentShowcase />);
    expect(screen.getByText('Speaking')).toBeInTheDocument();
    expect(caption()).toContain('virtual assistant from Adsinfi Digital Marketing');
    expect(screen.getByText(/Details appear here/)).toBeInTheDocument();
    advance(ORB_TIMING.speaking);
    expect(screen.getByText('Listening')).toBeInTheDocument();
    expect(caption()).toBe('Yes, go ahead.');
    advance(ORB_TIMING.listening);
    expect(screen.getByText('Thinking…')).toBeInTheDocument();
    advance(ORB_TIMING.thinking);
    expect(caption()).toContain('Which area are you looking in');
    advance(ORB_TIMING.speaking);
    expect(caption()).toBe('Near Baner, around 80 lakh.');
    expect(screen.getByLabelText('Details captured')).toHaveTextContent('budget: ₹80 lakh');
  });

  it('shows a still, finished frame for reduced motion', () => {
    setReducedMotion(true);
    render(<VoiceAgentShowcase />);
    expect(caption()).toContain('send the details on WhatsApp');
    expect(screen.getByLabelText('Details captured')).toHaveTextContent('outcome: Site visit booked');
    advance(60_000);
    expect(caption()).toContain('send the details on WhatsApp');
  });
});
