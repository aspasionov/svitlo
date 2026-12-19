import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { verifyInitData, isAllowed } from './auth.js';
import * as store from './db.js';

const PUBLIC_DIR = path.resolve('public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function authorize(req) {
  if (config.devNoAuth) return { id: 0, first_name: 'dev' };
  const user = verifyInitData(req.headers['x-telegram-init-data']);
  if (!user || !isAllowed(user.id)) return null;
  return user;
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return json(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return json(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
  });
}

export function startServer(monitor) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/healthz') return json(res, 200, { ok: true });

    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET') return json(res, 405, { error: 'method' });
      if (!authorize(req)) return json(res, 401, { error: 'unauthorized' });

      if (url.pathname === '/api/state') return json(res, 200, monitor.snapshot());

      if (url.pathname === '/api/history') {
        const hours = Math.min(Math.max(Number(url.searchParams.get('hours')) || 24, 1), 24 * 14);
        const since = Date.now() - hours * 3600000;
        return json(res, 200, { readings: store.readings(since), events: store.events(since) });
      }
      return json(res, 404, { error: 'not found' });
    }

    if (req.method !== 'GET') return json(res, 405, { error: 'method' });
    serveStatic(req, res, url.pathname);
  });

  server.listen(config.port, config.host, () => {
    console.log(`HTTP: http://${config.host}:${config.port}`);
  });
  return server;
}
