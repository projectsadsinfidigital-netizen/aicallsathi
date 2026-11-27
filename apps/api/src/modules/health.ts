import { withServiceContext } from '@voxlead/database';
import { defineRoute } from '../http/route.js';

export const healthRoutes = [
  defineRoute({
    method: 'get',
    path: '/health',
    summary: 'Liveness probe',
    tag: 'System',
    auth: false,
    responses: { 200: 'Service is running' },
    handler: async ({ deps }) => ({
      data: {
        status: 'ok',
        service: 'api',
        integrationMode: deps.config.integrationMode,
        billingMode: deps.config.billing.mode,
      },
    }),
  }),
  defineRoute({
    method: 'get',
    path: '/health/ready',
    summary: 'Readiness probe (checks the database)',
    tag: 'System',
    auth: false,
    responses: { 200: 'Ready', 503: 'Database unavailable' },
    handler: async ({ deps, req }) => {
      try {
        await withServiceContext(deps.db, { requestId: req.requestId }, (tx) => tx.query('select 1'));
        return { data: { status: 'ready', database: 'ok' } };
      } catch (error) {
        deps.logger.warn({ err: error }, 'readiness check failed');
        return { status: 503, data: { status: 'not_ready', database: 'unavailable' } };
      }
    },
  }),
];
