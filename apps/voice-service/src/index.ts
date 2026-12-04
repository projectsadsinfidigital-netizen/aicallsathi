import { pino } from 'pino';
import { z } from 'zod';
import { createVoiceServer } from './server.js';

const env = z
  .object({
    VOICE_SERVICE_PORT: z.coerce.number().int().default(4100),
    LOG_LEVEL: z.string().default('info'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    VOXLEAD_INTEGRATION_MODE: z.enum(['mock', 'sandbox', 'live']).optional(),
  })
  .transform((e) => ({ ...e, VOXLEAD_INTEGRATION_MODE: e.VOXLEAD_INTEGRATION_MODE ?? (e.NODE_ENV === 'production' ? 'live' : 'mock') }))
  .refine((e) => !(e.NODE_ENV === 'production' && e.VOXLEAD_INTEGRATION_MODE === 'mock'), 'VOXLEAD_INTEGRATION_MODE=mock is not allowed in production')
  .parse(process.env);

const logger = pino({ level: env.LOG_LEVEL });
const server = createVoiceServer({ integrationMode: env.VOXLEAD_INTEGRATION_MODE });
server.listen(env.VOICE_SERVICE_PORT, () => {
  logger.info(`voice-service (skeleton) listening on http://localhost:${env.VOICE_SERVICE_PORT}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
