import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './paths.mjs';
import { clientId, readJson, writeJson } from './config.mjs';
import { hide, log } from './log.mjs';
import { tr } from './i18n.mjs';

const FILE = path.join(DATA, 'twitch.json');
const SCOPES = 'channel:read:stream_key channel:manage:clips';
// Wird erst angefragt, wenn jemand Titel ändern, den Chat nutzen oder Momente als Twitch-Clip sichern will
const EXTRA = 'channel:manage:broadcast user:read:chat user:write:chat clips:edit';
const ID = 'https://id.twitch.tv/oauth2';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (url, body) => fetch(url, { method: 'POST', body: new URLSearchParams(body), signal: AbortSignal.timeout(15000) });

/** Twitch-Login per Device Code: kein Client-Secret, kein eigener Webserver im Internet nötig. */
export class Twitch {
  user = null; pending = null; error = ''; live = null; liveAt = 0; channel = null; ingestHost = '';
  #tok = null; #refreshing = null; #attempt = 0;

  constructor({ onLogin }) { this.onLogin = onLogin; }
  get status() { return { configured: !!clientId(), user: this.user, pending: this.pending, error: this.error, live: this.live, channel: this.channel, canTitle: this.can('channel:manage:broadcast'), canChat: this.can('user:read:chat'), canClip: this.can('clips:edit') }; }
  can(scope) { return !!this.#tok?.scopes?.includes(scope); }

  #save(t) {
    this.#tok = t;
    if (t) { hide(t.access); hide(t.refresh); writeJson(FILE, t); } else fs.rmSync(FILE, { force: true });
  }
  async init() {
    const t = readJson(FILE, null);
    if (t?.access && t.clientId === clientId()) {
      this.#tok = t; this.user = t.user; hide(t.access); hide(t.refresh);
      await this.#validate();
      await this.#loadUser().catch(() => { /* gespeicherte Angaben reichen */ });
      this.#pollLive();
    }
    // Twitch verlangt eine stündliche Prüfung des Tokens
    setInterval(() => this.#tok && this.#validate(), 3600e3).unref();
    setInterval(() => this.#tok && this.#pollLive(), 60e3).unref();
  }

  async #loadUser() {
    const u = (await this.api('users')).data[0];
    this.user = { id: u.id, login: u.login, name: u.display_name, avatar: u.profile_image_url };
    this.#save({ ...this.#tok, user: this.user });
  }

  async login(extra = false) {
    const id = clientId();
    if (!id) throw new Error(tr`Es ist noch keine Twitch-Client-ID hinterlegt.`);
    const scopes = extra ? `${SCOPES} ${EXTRA}` : SCOPES;
    const r = await post(`${ID}/device`, { client_id: id, scopes });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(tr`Twitch lehnt die Anmeldung ab: ${j.message || r.status}`);
    const uri = new URL(j.verification_uri);
    if (uri.protocol !== 'https:' || !/(^|\.)twitch\.tv$/.test(uri.hostname)) throw new Error(tr`Unerwartete Anmeldeadresse.`);
    const attempt = ++this.#attempt;
    this.error = '';
    this.pending = { code: j.user_code, uri: uri.href, expiresAt: Date.now() + j.expires_in * 1000 };
    this.#waitForUser(attempt, id, j, scopes);
  }
  cancel() { this.#attempt++; this.pending = null; }

  async #waitForUser(attempt, id, { device_code, interval }, scopes) {
    let wait = (interval || 5) * 1000;
    const until = this.pending.expiresAt;
    while (Date.now() < until) {
      await sleep(wait);
      if (attempt !== this.#attempt) return;
      try {
        const r = await post(`${ID}/token`, { client_id: id, scopes, scope: scopes, device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
        const j = await r.json();
        if (attempt !== this.#attempt) return;
        if (r.ok) {
          this.#save({ clientId: id, access: j.access_token, refresh: j.refresh_token, scopes: Array.isArray(j.scope) ? j.scope : scopes.split(' ') });
          await this.#loadUser();
          this.pending = null;
          log('ok', tr`Bei Twitch angemeldet als ${this.user.name}`);
          this.#pollLive();
          this.onLogin();
          return;
        }
        if (j.message === 'slow_down') wait += 5000;
        else if (j.message !== 'authorization_pending') { this.pending = null; this.error = tr`Anmeldung fehlgeschlagen: ${j.message || r.status}`; return; }
      } catch (e) { log('warn', tr`Twitch-Anmeldung: ${e.message}`); }
    }
    if (attempt === this.#attempt) { this.pending = null; this.error = tr`Der Code ist abgelaufen. Bitte neu anmelden.`; }
  }

  async logout() {
    this.cancel();
    const t = this.#tok;
    this.user = null; this.live = null; this.channel = null; this.error = ''; this.#save(null);
    if (t) await post(`${ID}/revoke`, { client_id: t.clientId, token: t.access }).catch(() => {});
    log('info', tr`Von Twitch abgemeldet`);
  }

  // Refresh-Tokens gelten nur einmal. Deshalb nie zwei Erneuerungen parallel und sofort speichern.
  #refresh() {
    return (this.#refreshing ??= (async () => {
      const t = this.#tok;
      const r = await post(`${ID}/token`, { client_id: t.clientId, grant_type: 'refresh_token', refresh_token: t.refresh });
      const j = await r.json().catch(() => ({}));
      if (this.#tok !== t) throw new Error(tr`Anmeldung wurde geändert.`);
      if (r.status === 400 || r.status === 401) {
        this.user = null; this.live = null; this.#save(null);
        this.error = tr`Die Twitch-Anmeldung ist abgelaufen. Bitte neu anmelden.`;
        log('error', this.error);
        throw new Error(this.error);
      }
      if (!r.ok) throw new Error(tr`Twitch ist gerade nicht erreichbar (${r.status})`);
      this.#save({ ...t, access: j.access_token, refresh: j.refresh_token || t.refresh });
    })().finally(() => { this.#refreshing = null; }));
  }
  async #validate() {
    try {
      const r = await fetch(`${ID}/validate`, { headers: { Authorization: `OAuth ${this.#tok.access}` }, signal: AbortSignal.timeout(15000) });
      if (r.status === 401) return await this.#refresh();
      const { scopes } = await r.json();
      if (Array.isArray(scopes) && scopes.join() !== this.#tok?.scopes?.join()) this.#save({ ...this.#tok, scopes });
    } catch (e) { log('warn', tr`Twitch-Prüfung: ${e.message}`); }
  }

  async api(pathname, params = [], body = null, { method = body ? 'POST' : 'GET', retry = true } = {}) {
    if (!this.#tok) throw new Error(tr`Nicht bei Twitch angemeldet.`);
    const r = await fetch(`https://api.twitch.tv/helix/${pathname}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${this.#tok.access}`, 'Client-Id': this.#tok.clientId, ...(body && { 'Content-Type': 'application/json' }) }, signal: AbortSignal.timeout(15000),
      method, body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401 && retry) { await this.#refresh(); return this.api(pathname, params, body, { method, retry: false }); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(tr`Twitch: ${j.message || r.status}`);
    return j;
  }

  /** Bald nachsehen, ob Twitch den Stream als live führt (nach dem Verbindungsaufbau) */
  checkLive() { return this.#pollLive(); }
  async #pollLive() {
    if (!this.user) return;
    try {
      const s = (await this.api('streams', [['user_id', this.user.id]])).data[0];
      this.live = s ? { viewers: s.viewer_count, title: s.title, game: s.game_name } : null;
      this.liveAt = Date.now();
      await this.loadChannel();
    } catch { /* nächster Versuch in einer Minute */ }
  }
  async loadChannel() {
    if (!this.user) throw new Error(tr`Nicht bei Twitch angemeldet.`);
    const c = (await this.api('channels', [['broadcaster_id', this.user.id]])).data[0];
    this.channel = c ? { title: c.title, gameId: c.game_id, game: c.game_name } : null;
  }
  async setChannel({ title, gameId }) {
    if (typeof title !== 'string' || !title.trim() || title.length > 140) throw new Error(tr`Der Titel braucht 1 bis 140 Zeichen.`);
    if (!/^\d{0,12}$/.test(gameId ?? '')) throw new Error(tr`Unbekannte Kategorie`);
    if (!this.user) throw new Error(tr`Nicht bei Twitch angemeldet.`);
    await this.api('channels', [['broadcaster_id', this.user.id]], { title: title.trim(), game_id: gameId ?? '' }, { method: 'PATCH' });
    await this.loadChannel();
    log('ok', tr`Titel und Kategorie bei Twitch geändert`);
  }
  async categories(query) {
    const q = String(query ?? '').trim().slice(0, 60);
    return q ? (await this.api('search/categories', [['query', q], ['first', '8']])).data.map((g) => ({ id: g.id, name: g.name })) : [];
  }

  async ingestUrl(testMode) {
    const key = (await this.api('streams/key', [['broadcaster_id', this.user.id]])).data[0].stream_key;
    hide(key);
    let tpl = 'rtmps://ingest.global-contribute.live-video.net/app/{stream_key}';
    try {
      const j = await (await fetch('https://ingest.twitch.tv/ingests', { signal: AbortSignal.timeout(5000) })).json();
      const t = j.ingests?.[0]?.url_template_secure;
      const host = t && new URL(t.replace('{stream_key}', 'x')).hostname;
      if (host && /(^|\.)(live-video\.net|twitch\.tv)$/.test(host)) { tpl = t; this.ingestHost = host; }
    } catch { /* Standardserver verwenden */ }
    return tpl.replace('{stream_key}', key) + (testMode ? '?bandwidthtest=true' : '');
  }

  /** Clip der letzten Sekunden. Twitch braucht bis zu 15 s, bis er abrufbar ist. */
  async createClip() {
    const id = (await this.api('clips', [['broadcaster_id', this.user.id]], null, { method: 'POST' })).data?.[0]?.id;
    if (!id || !/^[\w-]+$/.test(id)) throw new Error(tr`Twitch hat keinen Clip erstellt.`);
    for (let i = 0; i < 7; i++) {
      await sleep(3000);
      const c = (await this.api('clips', [['id', id]])).data?.[0];
      if (c) return { id, url: /^https:\/\/([\w-]+\.)?twitch\.tv\//.test(c.url) ? c.url : `https://clips.twitch.tv/${id}` };
    }
    throw new Error(tr`Twitch hat den Clip nicht fertiggestellt.`);
  }

  async clips({ count, days, skip }) {
    const out = [];
    let after = '';
    do {
      const q = [['broadcaster_id', this.user.id], ['first', '100']];
      if (days) q.push(['started_at', new Date(Date.now() - days * 864e5).toISOString()], ['ended_at', new Date().toISOString()]);
      if (after) q.push(['after', after]);
      const j = await this.api('clips', q);
      out.push(...j.data.filter((c) => /^[\w-]+$/.test(c.id) && !skip.has(c.id)));
      after = j.pagination?.cursor || '';
    } while (after && out.length < count);
    return out.slice(0, count);
  }
  /** Clips des eigenen Kanals, die seit `since` erstellt wurden (auch von Zuschauern) */
  async clipsSince(since) {
    const j = await this.api('clips', [['broadcaster_id', this.user.id], ['first', '20'], ['started_at', new Date(since).toISOString()], ['ended_at', new Date().toISOString()]]);
    return j.data.filter((c) => /^[\w-]+$/.test(c.id)).map((c) => ({ id: c.id, url: /^https:\/\/([\w-]+\.)?twitch\.tv\//.test(c.url) ? c.url : `https://clips.twitch.tv/${c.id}`, by: String(c.creator_name ?? ''), byId: String(c.creator_id ?? ''), title: String(c.title ?? ''), at: Date.parse(c.created_at) || Date.now() }));
  }
  /** Offizielle Download-Adressen, maximal 10 Clips pro Anfrage. */
  async clipDownloads(ids) {
    const map = new Map();
    for (let i = 0; i < ids.length; i += 10) {
      const q = [['editor_id', this.user.id], ['broadcaster_id', this.user.id], ...ids.slice(i, i + 10).map((id) => ['clip_id', id])];
      for (const d of (await this.api('clips/downloads', q)).data) map.set(d.clip_id, d.landscape_download_url || d.portrait_download_url);
    }
    return map;
  }
}
