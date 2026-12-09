import { useMutation } from '@tanstack/react-query';
import { LEAD_CSV_COLUMNS, type CrmConfigDTO, type ImportResultDTO } from '@voxlead/shared-types';
import Papa from 'papaparse';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Alert, Label, NativeSelect } from '@/components/ui/primitives';
import { crmBase, useInvalidateCrm } from '@/hooks/use-crm';
import { api, errorMessage } from '@/lib/api';

const CHUNK = 500;
const MAX_ROWS = 20_000;
const norm = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, '_');

/** Guesses which VoxLead column a CSV header means. */
export function guessColumn(header: string, targets: string[]): string {
  const h = norm(header);
  const aliases: Record<string, string> = { name: 'first_name', firstname: 'first_name', lastname: 'last_name', surname: 'last_name', mobile: 'phone', phone_number: 'phone', e_mail: 'email', email_address: 'email', organisation: 'company', organization: 'company', budget: 'budget_amount', timeline: 'purchase_timeline', state: 'region', country: 'country_code' };
  const candidate = aliases[h] ?? h;
  return targets.includes(candidate) ? candidate : '';
}

export function ImportDialog({ orgId, config, open, onOpenChange }: { orgId: string; config: CrmConfigDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const invalidate = useInvalidateCrm(orgId);
  const [file, setFile] = React.useState<{ name: string; headers: string[]; rows: Record<string, string>[] } | null>(null);
  const [mapping, setMapping] = React.useState<Record<string, string>>({});
  const [mode, setMode] = React.useState<'skip' | 'update' | 'create_lead'>('skip');
  const [parseError, setParseError] = React.useState<string | null>(null);
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = React.useState<ImportResultDTO | null>(null);
  const targets = [...LEAD_CSV_COLUMNS, ...config.customFields.filter((f) => !f.archived).map((f) => f.key)];

  function reset() {
    setFile(null);
    setMapping({});
    setParseError(null);
    setProgress(null);
    setResult(null);
  }
  function close(o: boolean) {
    onOpenChange(o);
    if (!o) reset();
  }

  function onFile(f: File | undefined) {
    if (!f) return;
    reset();
    Papa.parse<Record<string, string>>(f, {
      header: true,
      skipEmptyLines: 'greedy',
      complete: (res) => {
        const headers = res.meta.fields ?? [];
        if (!headers.length || !res.data.length) return setParseError('The file has no header row or no data.');
        if (res.data.length > MAX_ROWS) return setParseError(`Import at most ${MAX_ROWS.toLocaleString()} rows at a time.`);
        setFile({ name: f.name, headers, rows: res.data });
        setMapping(Object.fromEntries(headers.map((h) => [h, guessColumn(h, targets)])));
      },
      error: (e) => setParseError(e.message),
    });
  }

  const run = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a file');
      const mapped = file.rows.map((r) => {
        const out: Record<string, string> = {};
        for (const [header, target] of Object.entries(mapping)) if (target && r[header] != null) out[target] = String(r[header]);
        return out;
      });
      const total: ImportResultDTO = { importId: '', totalRows: 0, created: 0, updated: 0, skipped: 0, failed: 0, errors: [] };
      for (let i = 0; i < mapped.length; i += CHUNK) {
        setProgress({ done: i, total: mapped.length });
        const r = await api.post<ImportResultDTO>(`${crmBase(orgId)}/leads/import`, { fileName: file.name, duplicateMode: mode, rows: mapped.slice(i, i + CHUNK) });
        total.importId = r.importId;
        total.totalRows += r.totalRows;
        total.created += r.created;
        total.updated += r.updated;
        total.skipped += r.skipped;
        total.failed += r.failed;
        total.errors.push(...r.errors.map((e) => ({ ...e, row: e.row + i })));
      }
      return total;
    },
    onSuccess: (r) => {
      setProgress(null);
      setResult(r);
      invalidate();
    },
    onError: () => setProgress(null),
  });

  const mappedCount = Object.values(mapping).filter(Boolean).length;
  const hasIdentity = Object.values(mapping).some((m) => ['first_name', 'last_name', 'email', 'phone', 'company'].includes(m));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import leads from CSV</DialogTitle>
          <DialogDescription>
            Match your columns to AI Call Sathi fields. Phone numbers without a country code use your organization&apos;s country. Rows that fail are reported and skipped.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-3 text-sm">
            <Alert variant={result.failed ? 'warning' : 'success'} title="Import finished">
              {result.created} created · {result.updated} updated · {result.skipped} skipped (duplicates) · {result.failed} failed, of {result.totalRows} rows.
            </Alert>
            {result.errors.length > 0 && (
              <div className="max-h-48 overflow-y-auto rounded-md border p-3 text-xs">
                {result.errors.map((e) => (
                  <p key={`${e.row}-${e.message}`}>
                    Row {e.row}: {e.message}
                  </p>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="import-file">CSV file</Label>
              <input id="import-file" type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} className="text-sm" />
              <p className="text-xs text-muted-foreground">
                Recognized columns: {LEAD_CSV_COLUMNS.join(', ')}
                {config.customFields.length ? `, plus custom fields (${config.customFields.map((f) => f.key).join(', ')})` : ''}. Separate multiple tags with “;”.
              </p>
            </div>
            {parseError && <Alert variant="destructive" title={parseError} />}
            {file && (
              <>
                <p className="text-sm">
                  <strong>{file.rows.length.toLocaleString()}</strong> rows in {file.name}. {mappedCount} of {file.headers.length} columns mapped.
                </p>
                <div className="grid max-h-64 gap-2 overflow-y-auto rounded-md border p-3 sm:grid-cols-2">
                  {file.headers.map((h) => (
                    <div key={h} className="grid gap-1">
                      <Label htmlFor={`map-${h}`} className="truncate text-xs text-muted-foreground">
                        {h}
                      </Label>
                      <NativeSelect id={`map-${h}`} value={mapping[h] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))}>
                        <option value="">Don&apos;t import</option>
                        {targets.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                  ))}
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="import-mode">When the email or phone already exists</Label>
                  <NativeSelect id="import-mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                    <option value="skip">Skip the row</option>
                    <option value="update">Update the existing lead (fill in empty contact fields)</option>
                    <option value="create_lead">Add a new lead for the existing contact</option>
                  </NativeSelect>
                </div>
                {!hasIdentity && <Alert variant="warning" title="Map at least one of: first name, last name, email, phone or company." />}
              </>
            )}
            {run.error && <Alert variant="destructive" title={errorMessage(run.error)} />}
            {progress && (
              <p className="text-sm text-muted-foreground" role="status">
                Importing… {progress.done.toLocaleString()} / {progress.total.toLocaleString()}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {result ? (
            <Button onClick={() => close(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => close(false)} disabled={run.isPending}>
                Cancel
              </Button>
              <Button onClick={() => run.mutate()} disabled={!file || !hasIdentity} loading={run.isPending}>
                Import {file ? file.rows.length.toLocaleString() : ''} rows
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
