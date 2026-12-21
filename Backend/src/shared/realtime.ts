import { Router } from 'express';
import type { RequestHandler, Response } from 'express';
import { requireAuth } from './middleware.js';

/**
 * Live updates. Every signed-in browser keeps one open "event stream" to the server. Whenever anyone saves a change,
 * the server pings every stream and each browser reloads the data it is showing, so nobody has to refresh the page.
 * The ping carries no data: each browser re-reads what it is allowed to see through the normal API.
 */
const clients = new Set<Response>();

function broadcast() {
  for (const res of clients) res.write('event: changed\ndata: 1\n\n');
}

/** After any successful create / update / delete, tell every open browser to refresh. */
export const announceChanges: RequestHandler = (req, res, next) => {
  const writes = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE';
  // signing in changes no business data
  if (writes && !req.originalUrl.startsWith('/api/auth/login')) {
    // "finish" runs once the response is sent, which is after the change has been committed to the database
    res.on('finish', () => {
      if (res.statusCode < 400) broadcast();
    });
  }
  next();
};

export const eventsRouter = Router();

eventsRouter.get('/', requireAuth, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // stops a reverse proxy such as nginx from holding the stream back
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  clients.add(res);
  // a quiet stream is dropped by proxies, so send a heartbeat now and then
  const beat = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(beat);
    clients.delete(res);
  });
});
