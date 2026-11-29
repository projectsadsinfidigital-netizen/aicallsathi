import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { setTheme, ThemeToggle } from './theme';

afterEach(() => {
  setTheme('light');
  localStorage.clear();
});

describe('ThemeToggle', () => {
  it('cycles light → dark → system, saves the choice and toggles the dark class', async () => {
    setTheme('light');
    render(<ThemeToggle />);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: /Light mode/ }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('voxlead-theme')).toBe('dark');
    await userEvent.click(screen.getByRole('button', { name: /Dark mode/ }));
    expect(localStorage.getItem('voxlead-theme')).toBe('system');
    expect(screen.getByRole('button', { name: /System theme/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /System theme/ }));
    expect(localStorage.getItem('voxlead-theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});
