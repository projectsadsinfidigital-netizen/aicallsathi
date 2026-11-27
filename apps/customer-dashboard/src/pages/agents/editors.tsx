import { Plus, Trash2 } from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';

export function TextArea({ className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn('min-h-20 w-full rounded-md border bg-card px-3 py-2 text-sm disabled:opacity-60', className)} {...props} />;
}

/** Editable list of short strings (objectives, handoff triggers…). */
export function StringListEditor({ label, values, onChange, placeholder, disabled, max = 20 }: { label: string; values: string[]; onChange: (v: string[]) => void; placeholder?: string; disabled?: boolean; max?: number }) {
  const [draft, setDraft] = React.useState('');
  const add = () => {
    if (!draft.trim() || values.length >= max) return;
    onChange([...values, draft.trim()]);
    setDraft('');
  };
  return (
    <div className="grid gap-2">
      <span className="text-sm font-medium">{label}</span>
      <ul className="space-y-1">
        {values.map((v, i) => (
          <li key={`${v}-${i}`} className="flex items-center gap-2">
            <Input aria-label={`${label} ${i + 1}`} value={v} disabled={disabled} onChange={(e) => onChange(values.map((x, j) => (j === i ? e.target.value : x)))} />
            <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${v}`} disabled={disabled} onClick={() => onChange(values.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
      {!disabled && (
        <div className="flex gap-2">
          <Input
            aria-label={`New ${label.toLowerCase()}`}
            placeholder={placeholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
          />
          <Button type="button" variant="outline" onClick={add} disabled={!draft.trim()}>
            <Plus aria-hidden /> Add
          </Button>
        </div>
      )}
    </div>
  );
}
