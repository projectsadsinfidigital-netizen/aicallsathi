import { z } from 'zod';
import type { RouteDef } from './http/route.js';

/**
 * Builds the OpenAPI 3.1 document directly from the route definitions, so the
 * documentation cannot drift from the routes that are actually registered.
 */
export function buildOpenApiDocument(routes: RouteDef[], basePath: string) {
  const paths: Record<string, Record<string, unknown>> = {};

  for (const r of routes) {
    const oasPath = basePath + r.path.replace(/:([A-Za-z]+)/g, '{$1}');
    const pathParams = [...r.path.matchAll(/:([A-Za-z]+)/g)].map((m) => ({
      name: m[1],
      in: 'path',
      required: true,
      schema: { type: 'string', format: 'uuid' },
    }));

    const queryParams: unknown[] = [];
    if (r.query) {
      const schema = z.toJSONSchema(r.query, { io: 'input', unrepresentable: 'any' }) as {
        properties?: Record<string, unknown>;
        required?: string[];
      };
      for (const [name, s] of Object.entries(schema.properties ?? {})) {
        queryParams.push({ name, in: 'query', required: schema.required?.includes(name) ?? false, schema: s });
      }
    }

    const responses: Record<string, unknown> = {};
    for (const [status, description] of Object.entries(r.responses)) {
      responses[status] = { description };
    }
    if (r.auth !== false) responses['401'] ??= { description: 'Not authenticated' };
    if (r.body || r.query) responses['422'] ??= { description: 'Validation failed' };
    if (r.sensitive) responses['429'] ??= { description: 'Rate limited' };

    paths[oasPath] ??= {};
    paths[oasPath][r.method] = {
      summary: r.summary,
      tags: [r.tag],
      ...(r.auth === false ? { security: [] } : {}),
      ...(r.permission ? { 'x-required-permission': r.permission } : {}),
      parameters: [...pathParams, ...queryParams],
      ...(r.body
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': { schema: z.toJSONSchema(r.body, { io: 'input', unrepresentable: 'any' }) },
              },
            },
          }
        : {}),
      responses,
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'AI Call Sathi API',
      version: '0.1.0',
      description:
        'AI Call Sathi customer API. Authenticate with a Supabase Auth access token: `Authorization: Bearer <token>`. ' +
        'Successful responses are wrapped in `{ "data": ... }`; errors in `{ "error": { code, message, requestId } }`.',
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
    security: [{ bearerAuth: [] }],
    paths,
  };
}
