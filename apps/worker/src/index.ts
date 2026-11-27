import { INTEGRATION_ENVIRONMENTS } from '@voxlead/shared-types';
import { Worker } from 'bullmq';
import { pino } from 'pino';
import { z } from 'zod';
import { processSystemJob, QUEUES, type SystemJob } from './jobs.js';

const env = z
  .object({
    REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
    LOG_LEVEL: z.string().default('info'),
    VOXLEAD_INTEGRATION_MODE: z.enum(INTEGRATION_ENVIRONMENTS).default('mock'),
  })
  .parse(process.env);

const logger = pino({ level: env.LOG_LEVEL });
const url = new URL(env.REDIS_URL);

const worker = new Worker<SystemJob['data'], unknown, SystemJob['name']>(
  QUEUES.system,
  (job) => processSystemJob({ name: job.name, data: job.data }),
  {
    connection: {
      host: url.hostname,
      port: Number(url.port || 6379),
      password: url.password || undefined,
      tls: url.protocol === 'rediss:' ? {} : undefined,
      maxRetriesPerRequest: null,
    },
    concurrency: 5,
  },
);

worker.on('ready', () => logger.info({ queue: QUEUES.system, mode: env.VOXLEAD_INTEGRATION_MODE }, 'worker ready'));
worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }, 'job failed'));
worker.on('error', (err) => logger.error({ err: err.message }, 'worker error (is Redis running? see README)'));

async function shutdown() {
  logger.info('worker shutting down');
  await worker.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
