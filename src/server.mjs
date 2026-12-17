import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './paths.mjs';
import { PORTS } from './config.mjs';
import { localize, t } from './i18n.mjs';

const HOSTS = new Set([`127.0.0.1:${PORTS.dashboard}`, `localhost:${PORTS.dashboard}`]);
const obsVersion = () => crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'public', 'obs.html'))).digest('hex').slice(0, 10);
const PAGES = { '/': 'index.html', '/obs': 'obs.html', '/handy': 'handy.html' };
const HEADERS = {
  'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob: https://static-cdn.jtvnw.net; media-src blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

const MAX_IMAGE = 15e6;
async function binary(req) {
  const parts = []; let n = 0;
  for await (const c of req) { parts.push(c); n += c.length; if (n > MAX_IMAGE) throw new Error(t`Das Bild ist größer als 15 MB.`); }
  return Buffer.concat(parts);
}
async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 20000) throw new Error(t`Anfrage zu groß`); }
  return s ? JSON.parse(s) : {};
}

/** Dashboard-Server. Nur auf diesem PC erreichbar; fremde Webseiten werden abgewiesen. */
export function createServer({ status, preview, live, link, qr, data, uploads, actions }) {
  return http.createServer(async (req, res) => {
    const send = (code, data, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { ...HEADERS, 'Content-Type': type });
      res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data));
    };
    try {
      // Host-Prüfung gegen DNS-Rebinding, Origin- und Typ-Prüfung gegen Anfragen fremder Seiten
      if (!HOSTS.has(req.headers.host)) return send(403, { error: t`Nicht erlaubt` });
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET') {
        if (Object.hasOwn(PAGES, url.pathname)) return send(200, localize(fs.readFileSync(path.join(ROOT, 'public', PAGES[url.pathname]), 'utf8')), 'text/html; charset=utf-8');
        if (url.pathname === '/api/status') return send(200, status());
        if (url.pathname === '/api/link') return send(200, link(url.searchParams), 'text/plain; charset=utf-8');
        if (url.pathname === '/api/qr.svg') return send(200, qr(url.searchParams), 'image/svg+xml');
        if (url.pathname === '/api/live.mp4') return live(res, { ...HEADERS, 'X-Page': obsVersion() }, url.searchParams.has('obs')) || send(404, { error: t`Noch kein Bild` });
        if (url.pathname === '/api/preview.jpg') {
          const img = await preview();
          return img ? send(200, img, 'image/jpeg') : send(404, { error: t`Noch kein Bild` });
        }
        const get = url.pathname.replace('/api/', '');
        if (Object.hasOwn(data, get)) { const { type, body: out } = await data[get](url.searchParams); return out == null ? send(404, { error: t`Nicht gefunden` }) : send(200, out, type); }
        return send(404, { error: t`Nicht gefunden` });
      }
      const origin = req.headers.origin;
      if (req.method !== 'POST' || (origin && !HOSTS.has(origin.replace(/^http:\/\//, '')))) return send(403, { error: t`Nicht erlaubt` });
      const name = url.pathname.replace('/api/', ''), type = req.headers['content-type'] ?? '';
      // Beide Typen kann eine fremde Seite nicht ohne Rückfrage des Browsers senden
      if (type === 'application/octet-stream' && Object.hasOwn(uploads, name)) { await uploads[name](await binary(req)); return send(200, status()); }
      if (!type.startsWith('application/json')) return send(403, { error: t`Nicht erlaubt` });
      if (!Object.hasOwn(actions, name)) return send(404, { error: t`Nicht gefunden` });
      await actions[name](await body(req));
      send(200, status());
    } catch (e) { if (!res.headersSent) send(400, { error: e.message }); }
  });
}
