import type { AuthClaims } from '@voxlead/database';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTPayload } from 'jose';
import { HttpError } from '../http/errors.js';

export type TokenVerifier = (token: string) => Promise<AuthClaims>;

export interface SupabaseVerifierOptions {
  supabaseUrl: string;
  issuer: string;
  /** Legacy shared secret (HS256). When omitted, HS256 tokens are rejected. */
  jwtSecret?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Verifies Supabase Auth access tokens.
 *  - HS256 tokens: verified with the project's JWT secret (local CLI default).
 *  - Asymmetric tokens (ES256/RS256): verified against the project's JWKS.
 * Only `role=authenticated` user tokens are accepted (anon/service keys are not).
 */
export function createSupabaseTokenVerifier(opts: SupabaseVerifierOptions): TokenVerifier {
  const secret = opts.jwtSecret ? new TextEncoder().encode(opts.jwtSecret) : undefined;
  const jwks = createRemoteJWKSet(new URL(`${opts.supabaseUrl}/auth/v1/.well-known/jwks.json`));

  return async (token) => {
    let payload: JWTPayload;
    try {
      const { alg } = decodeProtectedHeader(token);
      const verifyOptions = { audience: 'authenticated', issuer: opts.issuer, clockTolerance: 5 };
      if (alg === 'HS256') {
        if (!secret) throw new Error('HS256 not configured');
        ({ payload } = await jwtVerify(token, secret, { ...verifyOptions, algorithms: ['HS256'] }));
      } else {
        ({ payload } = await jwtVerify(token, jwks, { ...verifyOptions, algorithms: ['ES256', 'RS256'] }));
      }
    } catch {
      throw new HttpError(401, 'INVALID_TOKEN', 'The access token is invalid or has expired.');
    }
    return toClaims(payload);
  };
}

/** Normalizes a verified payload into the minimal claims forwarded to Postgres. */
export function toClaims(payload: JWTPayload): AuthClaims {
  if (payload.role !== 'authenticated' || typeof payload.sub !== 'string' || !UUID_RE.test(payload.sub)) {
    throw new HttpError(401, 'INVALID_TOKEN', 'A signed-in user token is required.');
  }
  const claims: AuthClaims = { sub: payload.sub, role: 'authenticated' };
  if (typeof payload.email === 'string') claims.email = payload.email.toLowerCase();
  if (payload.aud) claims.aud = payload.aud;
  if (typeof payload.session_id === 'string') claims.session_id = payload.session_id;
  if (typeof payload.aal === 'string') claims.aal = payload.aal;
  if (typeof payload.exp === 'number') claims.exp = payload.exp;
  return claims;
}
