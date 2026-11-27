export interface QueryResult<T> {
  rows: T[];
}

/** Anything that can run a parameterized query (a pool, a client, a transaction). */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Database extends Queryable {
  /** Runs `fn` inside BEGIN/COMMIT on a single connection; ROLLBACK on throw. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Verified JWT claims forwarded to Postgres as `request.jwt.claims`. */
export interface AuthClaims {
  sub: string;
  email?: string;
  role: 'authenticated';
  aud?: string | string[];
  [claim: string]: unknown;
}

/** Request metadata recorded in audit logs. */
export interface RequestMeta {
  requestId?: string;
  ip?: string;
  userAgent?: string;
}
