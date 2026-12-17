import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './paths.mjs';
import { PORTS } from './config.mjs';

const HOSTS = new Set([`127.0.0.1:${PORTS.dashboard}`, `localhost:${PORTS.dashboard}`]);
const obsVersion = () => crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'public', 'obs.html'))).digest('hex').slice(0, 10);
const PAGES = { '/': 'index.html', '/obs': 'obs.html' };
const HEADERS = {
  'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob: https://static-cdn.jtvnw.net; media-src blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 20000) throw new Error('Anfrage zu groß'); }
  return s ? JSON.parse(s) : {};
}

/** Dashboard-Server. Nur auf diesem PC erreichbar; fremde Webseiten werden abgewiesen. */
export function createServer({ status, preview, live, link, qr, actions }) {
  return http.createServer(async (req, res) => {
    const send = (code, data, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { ...HEADERS, 'Content-Type': type });
      res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data));
    };
    try {
      // Host-Prüfung gegen DNS-Rebinding, Origin- und Typ-Prüfung gegen Anfragen fremder Seiten
      if (!HOSTS.has(req.headers.host)) return send(403, { error: 'Nicht erlaubt' });
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET') {
        if (Object.hasOwn(PAGES, url.pathname)) return send(200, fs.readFileSync(path.join(ROOT, 'public', PAGES[url.pathname])), 'text/html; charset=utf-8');
        if (url.pathname === '/api/status') return send(200, status());
        if (url.pathname === '/api/link') return send(200, link(url.searchParams), 'text/plain; charset=utf-8');
        if (url.pathname === '/api/qr.svg') return send(200, qr(url.searchParams), 'image/svg+xml');
        if (url.pathname === '/api/live.mp4') return live(res, { ...HEADERS, 'X-Page': obsVersion() }, url.searchParams.has('obs')) || send(404, { error: 'Noch kein Bild' });
        if (url.pathname === '/api/preview.jpg') {
          const img = await preview();
          return img ? send(200, img, 'image/jpeg') : send(404, { error: 'Noch kein Bild' });
        }
        return send(404, { error: 'Nicht gefunden' });
      }
      const origin = req.headers.origin;
      if (req.method !== 'POST' || (origin && !HOSTS.has(origin.replace(/^http:\/\//, ''))) || !req.headers['content-type']?.startsWith('application/json')) {
        return send(403, { error: 'Nicht erlaubt' });
      }
      const name = url.pathname.replace('/api/', '');
      if (!Object.hasOwn(actions, name)) return send(404, { error: 'Nicht gefunden' });
      await actions[name](await body(req));
      send(200, status());
    } catch (e) { if (!res.headersSent) send(400, { error: e.message }); }
  });
}
