import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function initials(nameOrEmail: string | null | undefined): string {
  const source = (nameOrEmail ?? '?').trim();
  const parts = source.includes('@') ? [source[0] ?? '?'] : source.split(/\s+/).slice(0, 2).map((p) => p[0] ?? '');
  return parts.join('').toUpperCase() || '?';
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso));
}
