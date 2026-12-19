/**
 * Media-stream WebSockets on the API's own HTTP server:
 *   wss://<public api>/api/v1/media/exotel/<providerAccountId>/<token>
 * The token is derived from the customer's own Exotel API token, so only the
 * URL shown to that customer opens a stream; anything else gets 401 before the
 * WebSocket handshake.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { withServiceContext } from '@voxlead/database';
import { WebSocketServer } from 'ws';
import { readCredentials } from '../../integrations/credentials.js';
import type { AppDeps } from '../../types.js';
import { exotelStreamToken, sameToken } from '../exotel.js';
import type { VoiceService } from '../service.js';
import { ExotelStreamSession, type SessionOptions } from './exotel-session.js';

const PATH = /^\/api\/v1\/media\/exotel\/([0-9a-f-]{36})\/([0-9a-f]{40})$/i;

export function attachMediaStreams(server: Server, deps: AppDeps & { voice: VoiceService }, opts: SessionOptions = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const m = PATH.exec(new URL(req.url ?? '/', 'http://x').pathname);
    if (!m) return; // not ours: leave it to other handlers (none today) / let it time out
    const [, accountId, token] = m;
    withServiceContext(deps.db, { requestId: randomUUID(), ip: req.socket.remoteAddress }, async (tx) => {
      const acc = (await tx.query<{ organization_id: string }>(`select organization_id from public.provider_accounts where id = $1 and provider = 'exotel' and status = 'connected'`, [accountId])).rows[0];
      if (!acc) return null;
      const creds = await readCredentials(tx, deps.config.credentialsKeyring, acc.organization_id, accountId!).catch(() => ({}) as Record<string, string>);
      return creds.apiToken && sameToken(exotelStreamToken(creds.apiToken, accountId!), token) ? acc.organization_id : null;
    })
      .then((orgId) => {
        if (!orgId) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          return socket.destroy();
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          const session = new ExotelStreamSession(
            { voice: deps.voice, config: deps.config, logger: deps.logger, fetch: deps.providerFetch ?? fetch },
            { id: accountId!, orgId },
            { send: (d) => ws.send(d), close: (code, reason) => ws.close(code, reason) },
            opts,
          );
          ws.on('message', (data, isBinary) => {
            if (!isBinary) session.handle(data.toString());
          });
          ws.on('close', () => session.shutdown());
          ws.on('error', (err) => deps.logger.warn({ err }, 'voice stream socket error'));
        });
      })
      .catch((err) => {
        deps.logger.error({ err }, 'voice stream upgrade failed');
        socket.destroy();
      });
  });
  return wss;
}
