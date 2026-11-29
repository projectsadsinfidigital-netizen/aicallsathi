import { Monitor, Moon, Sun } from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui/button';

export type ThemeChoice = 'light' | 'dark' | 'system';
const STORAGE_KEY = 'voxlead-theme';
const ORDER: ThemeChoice[] = ['light', 'dark', 'system'];

function systemPrefersDark() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}
function readChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}
function apply(choice: ThemeChoice) {
  const dark = choice === 'dark' || (choice === 'system' && systemPrefersDark());
  document.documentElement.classList.toggle('dark', dark);
}

/** Light / dark / system theme, saved per browser, shared by every component. */
const listeners = new Set<() => void>();
let current: ThemeChoice = typeof window === 'undefined' ? 'system' : readChoice();

export function setTheme(choice: ThemeChoice) {
  current = choice;
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    /* private mode: keep it for this page only */
  }
  apply(choice);
  listeners.forEach((l) => l());
}

export function useTheme() {
  const choice = React.useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => current,
    () => 'system' as ThemeChoice,
  );
  // Follow the operating system while on "system".
  React.useEffect(() => {
    apply(choice);
    if (choice !== 'system' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => apply('system');
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [choice]);
  return { choice, setTheme };
}

const LABELS: Record<ThemeChoice, string> = { light: 'Light mode', dark: 'Dark mode', system: 'System theme' };
const ICONS = { light: Sun, dark: Moon, system: Monitor };

/** Cycles light → dark → system. */
export function ThemeToggle({ className }: { className?: string }) {
  const { choice } = useTheme();
  const Icon = ICONS[choice];
  const next = ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length]!;
  return (
    <Button variant="ghost" size="icon" className={className} aria-label={`${LABELS[choice]} (switch to ${LABELS[next].toLowerCase()})`} title={LABELS[choice]} onClick={() => setTheme(next)}>
      <Icon aria-hidden />
    </Button>
  );
}
