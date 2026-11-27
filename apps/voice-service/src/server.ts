import { createServer, type Server } from 'node:http';
import express from 'express';
import helmet from 'helmet';
import { WebSocketServer } from 'ws';

/**
 * Persistent voice service (skeleton). In Phase 6 this process will host
 * provider media-stream WebSockets (e.g. Exotel/Twilio/Plivo) and bridge them
 * to the AI voice engine. It must run on persistent hosting — never on
 * short-lived serverless functions.
 *
 * Phase 1: health endpoint only. WebSocket upgrades are refused with an
 * explicit "not implemented" close code so nothing pretends to work.
 */
export const WS_NOT_IMPLEMENTED = 1013; // "Try again later"

export function createVoiceServer(opts: { integrationMode: string }): Server {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.get('/health', (_req, res) => {
    res.json({ data: { status: 'ok', service: 'voice-service', integrationMode: opts.integrationMode, mediaStreams: 'not_implemented' } });
  });
  app.use((_req, res) => res.status(404).json({ error: { code: 'ROUTE_NOT_FOUND', message: 'Route not found.' } }));

  const server = createServer(app);
  const wss = new WebSocketServer({ server, path: '/media' });
  wss.on('connection', (socket) => {
    socket.close(WS_NOT_IMPLEMENTED, 'Voice media streams are not implemented yet (Phase 6).');
  });
  return server;
}
