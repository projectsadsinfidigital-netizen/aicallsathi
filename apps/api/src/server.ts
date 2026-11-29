import { readFileSync } from 'node:fs';
import { createPgDatabase } from '@voxlead/database';
import { pino } from 'pino';
import { createApp } from './app.js';
import type { Scheduler } from './automation/scheduler.js';
import { createSupabaseTokenVerifier } from './auth/token-verifier.js';
import { loadConfig } from './config.js';
import { loadPlatformSettings } from './platform/settings.js';

const config = loadConfig();
const logger = pino({
  level: config.logLevel,
  ...(config.nodeEnv === 'development'
    ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } } }
    : {}),
});

if (config.integrationMode !== 'mock') {
  logger.warn(
    { integrationMode: config.integrationMode },
    'Integration mode (from .env) is not "mock": customers can connect real provider accounts. It can also be changed in Superadmin → Platform settings.',
  );
}

const db = createPgDatabase({
  connectionString: config.database.url,
  ssl: config.database.ssl,
  sslCa: config.database.sslCaFile ? readFileSync(config.database.sslCaFile, 'utf8') : undefined,
  maxConnections: config.database.poolMax,
  applicationName: 'voxlead-api',
});

const verifyToken = createSupabaseTokenVerifier({
  supabaseUrl: config.supabase.url,
  issuer: config.supabase.jwtIssuer,
  jwtSecret: config.supabase.jwtSecret,
});

const app = createApp({ config, db, verifyToken, logger });

// Settings saved in Superadmin → Platform settings override .env. Load them before
// serving, then refresh every minute so every API instance picks up changes.
const refreshSettings = () =>
  loadPlatformSettings(db, config)
    .then((warnings) => warnings.forEach((w) => logger.warn(w)))
    .catch((err) => logger.error({ err }, 'could not load platform settings; using .env values'));
await refreshSettings();
logger.info({ integrationMode: config.integrationMode, demoCall: config.demoCall.mode, publicApiUrl: config.voice.publicApiUrl ?? null }, 'platform settings');
const settingsTimer = setInterval(refreshSettings, 60_000);
settingsTimer.unref();

const server = app.listen(config.port, config.host, () => {
  logger.info(`VoxLead API listening on http://localhost:${config.port}/api/v1 (docs: /api/docs)`);
});

// Campaign dialing + workflow runs. Disable with SCHEDULER_ENABLED=false.
const scheduler = app.locals.scheduler as Scheduler;
if (process.env.SCHEDULER_ENABLED !== 'false') {
  scheduler.start(Number(process.env.SCHEDULER_INTERVAL_MS ?? 15_000));
  logger.info('automation scheduler started');
}

function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  scheduler.stop();
  server.close(() => {
    db.close().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
