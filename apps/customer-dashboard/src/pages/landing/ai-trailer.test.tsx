import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTrailer, TRAILER_SCRIPT } from './AiTrailer';

const setReducedMotion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));

/** Advances one scripted step per act (each step schedules the next after re-rendering). */
const steps = (n: number) => { for (let i = 0; i < n; i++) act(() => void vi.advanceTimersByTime(2200)); };

beforeEach(() => vi.useFakeTimers());
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe('AiTrailer', () => {
  it('plays the call turn by turn and fills the CRM record, then offers a replay', () => {
    setReducedMotion(false);
    render(<AiTrailer />);
    expect(screen.getByText('Dialing…')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByText(/virtual assistant from Skyline Homes/)).toBeInTheDocument();
    expect(screen.getByText('AI agent speaking')).toBeInTheDocument();
    expect(screen.queryByText('₹80 lakh')).not.toBeInTheDocument();
    steps(1);
    expect(screen.getByText('Priya speaking')).toBeInTheDocument();
    expect(screen.getByText('00:02')).toBeInTheDocument();
    steps(2);
    expect(screen.getByText('₹80 lakh')).toBeInTheDocument();
    expect(screen.getByText('Baner')).toBeInTheDocument();
    steps(TRAILER_SCRIPT.length);
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Call ended')).toBeInTheDocument();
    expect(screen.getByText('Site visit booked · Sat 11:00')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: /Replay/ }).click());
    expect(screen.getByText('Dialing…')).toBeInTheDocument();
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
    expect(screen.getByText(/I’ll send the details on WhatsApp/)).toBeInTheDocument();
  });
});
