/**
 * Domain ownership checks for connected websites.
 *  - dns_txt:   TXT record at _voxlead.<domain> = "voxlead-site-verification=<token>"
 *  - html_file: https://<domain>/.well-known/voxlead-verification.txt contains <token>
 * The file check fetches a customer-supplied host from our server, so it only
 * uses HTTPS on port 443, never follows redirects, refuses hosts that resolve to
 * private/loopback addresses, and reads at most 4 KB with a short timeout.
 */
import { lookup as dnsLookup, resolveTxt as dnsResolveTxt } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface DnsDeps {
  resolveTxt: (host: string) => Promise<string[][]>;
  lookup: (host: string) => Promise<Array<{ address: string; family: number }>>;
}

export const systemDns: DnsDeps = {
  resolveTxt: (host) => dnsResolveTxt(host),
  lookup: (host) => dnsLookup(host, { all: true, verbatim: true }),
};

export const dnsRecordName = (domain: string) => `_voxlead.${domain}`;
export const dnsRecordValue = (token: string) => `voxlead-site-verification=${token}`;
export const VERIFICATION_FILE_PATH = '/.well-known/voxlead-verification.txt';

export type CheckResult = { ok: true } | { ok: false; error: string };

export function isPrivateAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) {
    const [a, b, c] = address.split('.').map(Number) as [number, number, number];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments, TEST-NET-1
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (v === 6) {
    // Normalise (lower case, compressed) so equivalent spellings compare equal.
    let x = address.toLowerCase();
    try {
      x = new URL(`http://[${x}]/`).hostname.slice(1, -1);
    } catch {
      return true;
    }
    if (x === '::' || x === '::1') return true;
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (dotted) return isPrivateAddress(dotted[1]!);
    // IPv4-mapped in hex form (::ffff:7f00:1 = 127.0.0.1).
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(x);
    if (hex) {
      const hi = parseInt(hex[1]!, 16);
      const lo = parseInt(hex[2]!, 16);
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return (
      /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff') ||
      x.startsWith('64:ff9b:') || // NAT64 (can reach IPv4 private ranges)
      x.startsWith('2002:') || // 6to4
      /^2001:0?:/.test(x) || // Teredo
      x.startsWith('2001:db8:') || // documentation
      x.startsWith('::') // other IPv4-compatible / reserved forms
    );
  }
  return true;
}

export async function checkDnsTxt(dns: DnsDeps, domain: string, token: string): Promise<CheckResult> {
  const name = dnsRecordName(domain);
  try {
    const records = await dns.resolveTxt(name);
    if (records.some((parts) => parts.join('').trim() === dnsRecordValue(token))) return { ok: true };
    return { ok: false, error: `A TXT record exists at ${name}, but none has the expected value. DNS changes can take up to an hour to appear.` };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'ENOTFOUND' || code === 'ENODATA') return { ok: false, error: `No TXT record found at ${name}. DNS changes can take up to an hour to appear.` };
    return { ok: false, error: `The DNS lookup for ${name} failed (${code ?? 'error'}). Try again shortly.` };
  }
}

async function fetchFile(dns: DnsDeps, fetchImpl: typeof fetch, host: string, token: string): Promise<CheckResult> {
  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host);
  } catch {
    return { ok: false, error: `${host} could not be resolved.` };
  }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return { ok: false, error: `${host} resolves to a private or reserved address.` };
  const url = `https://${host}${VERIFICATION_FILE_PATH}`;
  try {
    const res = await fetchImpl(url, { redirect: 'manual', headers: { Accept: 'text/plain', 'User-Agent': 'VoxLead-Site-Verification/1.0' }, signal: AbortSignal.timeout(8_000) });
    if (res.status >= 300 && res.status < 400) return { ok: false, error: `${url} redirects. Serve the file directly (redirects are not followed).` };
    if (res.status !== 200) return { ok: false, error: `${url} returned HTTP ${res.status}.` };
    const text = (await readLimited(res, 4096)).trim();
    return text.includes(token) ? { ok: true } : { ok: false, error: `${url} does not contain the verification token.` };
  } catch {
    return { ok: false, error: `${url} could not be reached over HTTPS.` };
  }
}

async function readLimited(res: Response, max: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, max);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max));
}

/** Tries the bare domain, then www. */
export async function checkHtmlFile(dns: DnsDeps, fetchImpl: typeof fetch, domain: string, token: string): Promise<CheckResult> {
  const first = await fetchFile(dns, fetchImpl, domain, token);
  if (first.ok) return first;
  const www = await fetchFile(dns, fetchImpl, `www.${domain}`, token);
  return www.ok ? www : first;
}
