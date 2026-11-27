import * as React from 'react';
import { cn } from '@/lib/utils';
import { Label } from './primitives';

/** Label + control + accessible error/description wiring. */
export function FormField({
  id,
  label,
  error,
  description,
  className,
  children,
}: {
  id: string;
  label: React.ReactNode;
  error?: string;
  description?: React.ReactNode;
  className?: string;
  children: React.ReactElement<{ id?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }>;
}) {
  const errorId = `${id}-error`;
  const descId = `${id}-description`;
  // The description is hidden while an error is shown, so only reference what is rendered.
  const describedBy = error ? errorId : description ? descId : undefined;
  return (
    <div className={cn('grid gap-2', className)}>
      <Label htmlFor={id}>{label}</Label>
      {React.cloneElement(children, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {description && !error && (
        <p id={descId} className="text-xs text-muted-foreground">
          {description}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
