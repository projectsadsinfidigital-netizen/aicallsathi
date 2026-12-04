import { readFileSync } from 'node:fs';
import { createPgDatabase } from '@voxlead/database';
import { INTEGRATION_ENVIRONMENTS } from '@voxlead/shared-types';
import { Queue, Worker } from 'bullmq';
import { pino } from 'pino';
import { z } from 'zod';
import { BILLING_SWEEP_EVERY_MS, processSystemJob, QUEUES, type SystemJob } from './jobs.js';

const env = z
  .object({
    REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
    LOG_LEVEL: z.string().default('info'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    VOXLEAD_INTEGRATION_MODE: z.enum(INTEGRATION_ENVIRONMENTS).optional(),
    DATABASE_URL: z.string().optional(),
    DATABASE_SSL: z.enum(['true', 'false', '1', '0', '']).optional(),
    DATABASE_SSL_CA_FILE: z.string().optional(),
  })
  .transform((e) => ({ ...e, VOXLEAD_INTEGRATION_MODE: e.VOXLEAD_INTEGRATION_MODE ?? (e.NODE_ENV === 'production' ? 'live' : 'mock') }))
  .refine((e) => !(e.NODE_ENV === 'production' && e.VOXLEAD_INTEGRATION_MODE === 'mock'), 'VOXLEAD_INTEGRATION_MODE=mock is not allowed in production')
  .parse(process.env);

const logger = pino({ level: env.LOG_LEVEL });
const url = new URL(env.REDIS_URL);
const connection = {
  host: url.hostname,
  port: Number(url.port || 6379),
  password: url.password || undefined,
  tls: url.protocol === 'rediss:' ? {} : undefined,
  maxRetriesPerRequest: null,
};

const db = env.DATABASE_URL
  ? createPgDatabase({
      connectionString: env.DATABASE_URL,
      ssl: env.DATABASE_SSL === 'true' || env.DATABASE_SSL === '1',
      sslCa: env.DATABASE_SSL_CA_FILE ? readFileSync(env.DATABASE_SSL_CA_FILE, 'utf8') : undefined,
      maxConnections: 3,
      applicationName: 'voxlead-worker',
    })
  : undefined;

const worker = new Worker<SystemJob['data'], unknown, SystemJob['name']>(
  QUEUES.system,
  (job) => processSystemJob({ name: job.name, data: job.data } as SystemJob, { db }),
  { connection, concurrency: 5 },
);

const queue = new Queue(QUEUES.system, { connection });
if (db) {
  // Idempotent: re-registering the scheduler on every start is safe.
  queue
    .upsertJobScheduler('billing-sweep', { every: BILLING_SWEEP_EVERY_MS }, { name: 'billing.sweep', data: {} })
    .then(() => logger.info({ everyMs: BILLING_SWEEP_EVERY_MS }, 'billing sweep scheduled'))
    .catch((err: Error) => logger.error({ err: err.message }, 'could not schedule billing sweep'));
} else {
  logger.warn('DATABASE_URL not set: billing.sweep is not scheduled (subscription access is still computed correctly by the database).');
}

worker.on('ready', () => logger.info({ queue: QUEUES.system, mode: env.VOXLEAD_INTEGRATION_MODE }, 'worker ready'));
worker.on('completed', (job, result) => {
  if (job.name === 'billing.sweep') logger.info({ result }, 'billing sweep finished');
});
worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }, 'job failed'));
worker.on('error', (err) => logger.error({ err: err.message }, 'worker error (is Redis running? see README)'));

async function shutdown() {
  logger.info('worker shutting down');
  await worker.close();
  await queue.close();
  await db?.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
