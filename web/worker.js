// app.bspicesim.com Worker. Static files never reach it (wrangler.jsonc: assets.run_worker_first is /api/*, /s/*, /mcp, /oauth/* and /.well-known/*).
//   POST /api/s        store a circuit (the text after "#c=" of a share link) and answer {"id":"abcd1234","key":"..."}:
//                      the key is the link's own delete key, kept only by the browser that made the link (its "Your short
//                      links" list); the Worker keeps a SHA-256 of it, never the key itself
//   GET  /api/s/<id>   the stored text (what the app fetches to open a short link), cached at the edge
//   DELETE /api/s/<id> delete the link, with its key in the x-bspice-key header: only the browser that made it can. A link
//                      made before links had keys (no row in share_keys) answers 403 no_key: ask in an issue
//   GET  /s/<id>       the short link people share: a 302 to /#s=<id>, which the app opens in the full editor.
//                      A link-preview bot (Slackbot, Twitterbot, ... share-tags.js) gets a small HTML page with the share-card
//                      tags instead, because bots follow no fragment and run no script; it never reads the stored circuit.
//   anything else that is not a file is a JSON 404
//   clean-up           expire old links, drop old counters, recount the stored bytes: run by the daily cron when the
//                      account has one, and otherwise by about one in 50 new links (at most once a day, see cleanUp)
// Why /#s=<id> and not /#c=<payload>: a circuit link can be 60 KB and more, far over what a Location header and the
// chat apps that copy it keep intact. The fragment never reaches a server.
//
// Abuse limits (security audit SA1, 19 Nov 2026), in the order a POST meets them:
//   same-origin only (Sec-Fetch-Site, Origin and the x-bspice header): another site cannot spend a visitor's cap
//   a burst limit per address (Rate Limiting binding, when the plan has it), 10 s body deadline, size cap
//   the payload must be a BetterSPICE circuit (validate.js: no junk, no zip bombs, no free file hosting)
//   a daily cap per address (IPv6 counted per /64) and a global daily cap, the per-address one first so a refused
//   request costs one write at most; a ceiling on the total bytes stored; links expire after EXPIRE_DAYS
// Stored: the circuit text, a creation time and a hash of the link's delete key. For the caps: a counter per SHA-256(day, secret salt, address or /64):
// the address itself is never stored, and counters of earlier days are deleted. No cookies, no user ids.

import { looksLikeCircuit } from './validate.js';
import { isPreviewBot, sharePage } from './share-tags.js';
import { handleClaude } from './claude.js';
import { ipKeyOf } from './ip.js';
export { ipKeyOf };

// Connect Claude (claude.js): the MCP server at /mcp, its OAuth endpoints and the tab's WebSocket. The Durable Object class must be exported from here.
export { Pairing } from './claude.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ID_RE = /^[A-Za-z0-9]{8}$/;
const KEY_RE = /^[A-Za-z0-9_-]{32}$/;
const ISSUES = 'https://github.com/arwidcool/BetterSPICE/issues';
const PAYLOAD_RE = /^~?[A-Za-z0-9_-]+$/;
const MIN_PAYLOAD = 12;
const BODY_DEADLINE_MS = 10000;

const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
};
const JSON_HEADERS = { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...JSON_HEADERS, ...extra } });
const fail = (status, code, message, extra) => json({ error: { code, message } }, status, extra);
const NOT_FOUND = 'This share link does not exist (it may have been mistyped, or it expired).';

const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };

/** 8 characters from 62, without modulo bias (bytes 248..255 are thrown away). */
function newId() {
  let s = '';
  while (s.length < 8) {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    for (const x of b) if (x < 248 && s.length < 8) s += ALPHABET[x % 62];
  }
  return s;
}

async function sha256Hex(text, chars = 32) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, chars);
}

/** A link's delete key: 24 random bytes, base64url (32 characters). */
function newKey() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The same text, compared in a time that does not depend on where they differ. */
function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Only the app's own page may make links: browsers send Sec-Fetch-Site and Origin, and a cross-site form or fetch
 *  cannot add the x-bspice header without a CORS preflight, which this Worker never grants. */
function sameOrigin(request, url) {
  const sfs = request.headers.get('sec-fetch-site');
  if (sfs && sfs !== 'same-origin') return false;
  const o = request.headers.get('origin');
  if (o && o !== url.origin) return false;
  return request.headers.get('x-bspice') === '1';
}

const BIG = Symbol('big'), SLOW = Symbol('slow');
/** The body as text, or BIG past `max` bytes, or SLOW when it has not all arrived within `ms`. */
async function readBody(request, max, ms) {
  const reader = request.body ? request.body.getReader() : null;
  const parts = [];
  let size = 0, timer;
  const stop = new Promise((_, rej) => { timer = setTimeout(() => rej(SLOW), ms); });
  try {
    while (reader) {
      const { done, value } = await Promise.race([reader.read(), stop]);
      if (done) break;
      size += value.length;
      if (size > max) { reader.cancel().catch(() => {}); return BIG; }
      parts.push(value);
    }
  } catch { if (reader) reader.cancel().catch(() => {}); return SLOW; }
  finally { clearTimeout(timer); }
  const bytes = new Uint8Array(size);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return new TextDecoder().decode(bytes).trim();
}

/** Count one link against `key` for `day`. False when the cap is already reached (and nothing is written then). */
async function take(db, day, key, cap) {
  const r = await db.prepare(
    'INSERT INTO quota (day, key, n) VALUES (?1, ?2, 1) ON CONFLICT (day, key) DO UPDATE SET n = n + 1 WHERE n < ?3 RETURNING n'
  ).bind(day, key, cap).first();
  return !!r;
}
async function give(db, day, key) {
  await db.prepare('UPDATE quota SET n = n - 1 WHERE day = ?1 AND key = ?2 AND n > 0').bind(day, key).run();
}

async function limited(binding, key) {
  if (!binding) return false;
  try { return !(await binding.limit({ key })).success; } catch { return false; }
}

async function createLink(request, env, url, ctx) {
  if (!env.DB || !env.IP_SALT) return fail(503, 'not_set_up', 'Short links are not set up on this server. Use the long link instead.');
  if (!sameOrigin(request, url)) return fail(403, 'forbidden', 'Short links can only be made from the BetterSPICE web app.');
  const ip = ipKeyOf(request.headers.get('cf-connecting-ip') || 'unknown');
  if (await limited(env.RL_POST, ip)) return fail(429, 'slow_down', 'Too many links in a short time. Wait a minute, or share the long link instead.', { 'retry-after': '60' });

  const max = num(env.MAX_LINK_BYTES, 65536);
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (type && !type.startsWith('text/plain')) return fail(415, 'bad_type', 'Send the link text as text/plain.');
  const declared = parseInt(request.headers.get('content-length') || '', 10);
  if (Number.isFinite(declared) && declared > max) return fail(413, 'too_big', `This circuit is too big for a short link (the limit is ${max} bytes). Share the long link instead.`);
  const payload = await readBody(request, max, BODY_DEADLINE_MS);
  if (payload === BIG) return fail(413, 'too_big', `This circuit is too big for a short link (the limit is ${max} bytes). Share the long link instead.`);
  if (payload === SLOW) return fail(408, 'too_slow', 'The circuit took too long to arrive. Try again.');
  if (payload.length < MIN_PAYLOAD || !PAYLOAD_RE.test(payload) || !(await looksLikeCircuit(payload))) {
    return fail(400, 'not_a_circuit', 'This is not a BetterSPICE circuit link.');
  }

  const day = new Date().toISOString().slice(0, 10);
  const ipKey = 'ip:' + await sha256Hex(`${day}|${env.IP_SALT}|${ip}`);
  const perIp = num(env.PER_IP_DAILY, 20), global = num(env.GLOBAL_DAILY, 1000);
  const secs = String(86400 - (Math.floor(Date.now() / 1000) % 86400));
  if (!await take(env.DB, day, ipKey, perIp)) {
    return fail(429, 'ip_limit', `Only ${perIp} short links a day from one address. Try again tomorrow, or share the long link instead.`, { 'retry-after': secs });
  }
  if (!await take(env.DB, day, 'all', global)) {
    await give(env.DB, day, ipKey);
    return fail(429, 'daily_limit', 'The share service has made all the links it can today. Try again tomorrow, or share the long link instead.', { 'retry-after': secs });
  }
  const back = async () => { await give(env.DB, day, ipKey); await give(env.DB, day, 'all'); };

  // Reserve space atomically: a separate SELECT lets concurrent requests pass the check before either UPDATE commits.
  const reserved = await env.DB.prepare("UPDATE meta SET n = n + ?1 WHERE k = 'bytes' AND n + ?1 <= ?2 RETURNING n")
    .bind(payload.length, num(env.MAX_TOTAL_BYTES, 300000000)).first();
  if (!reserved) {
    await back();
    return fail(507, 'store_full', 'The share service is full right now. Share the long link instead.');
  }
  const refundBytes = async () => {
    await env.DB.prepare("UPDATE meta SET n = MAX(0, n - ?1) WHERE k = 'bytes'").bind(payload.length).run();
  };

  const now = Math.floor(Date.now() / 1000);
  // a database the new schema.sql was not applied to yet has no share_keys: links are still made, without a key
  let keyed = true;
  for (let tries = 0; tries < 5; tries++) {
    const id = newId();
    const key = newKey();
    try {
      // one transaction: a clash on the id rolls back all, and the loop tries another id
      await env.DB.batch([
        env.DB.prepare('INSERT INTO shares (id, payload, created) VALUES (?1, ?2, ?3)').bind(id, payload, now),
        ...(keyed ? [env.DB.prepare('INSERT INTO share_keys (id, key_hash, created) VALUES (?1, ?2, ?3)').bind(id, await sha256Hex(key, 64), now)] : []),
      ]);
      if (Math.random() < 0.02) ctx.waitUntil(cleanUp(env).catch(() => {}));
      return json(keyed ? { id, key } : { id }, 201);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (keyed && /no such table/i.test(msg)) { keyed = false; continue; }
      if (!/UNIQUE|constraint/i.test(msg)) break;
    }
  }
  await refundBytes();
  await back();
  return fail(500, 'store_failed', 'The link could not be stored. Try again in a moment.');
}

async function readLink(id, env, head, ctx, request) {
  const cache = caches.default;
  const key = new Request(new URL('/api/s/' + id, request.url).href);
  const hit = await cache.match(key);
  if (hit) return head ? new Response(null, hit) : hit;
  if (await limited(env.RL_GET, ipKeyOf(request.headers.get('cf-connecting-ip') || 'unknown'))) {
    return fail(429, 'slow_down', 'Too many requests. Wait a minute.', { 'retry-after': '60' });
  }
  if (!env.DB) return fail(503, 'not_set_up', 'Short links are not set up on this server.');
  const row = await env.DB.prepare('SELECT payload FROM shares WHERE id = ?1').bind(id).first();
  const res = row
    // the text of an id never changes; a day at the edge (not a year) so an expired link is gone a day later
    ? new Response(row.payload, { headers: { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' } })
    : new Response(JSON.stringify({ error: { code: 'not_found', message: NOT_FOUND } }),
        { status: 404, headers: { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60' } });
  ctx.waitUntil(cache.put(key, res.clone()));
  return head ? new Response(null, res) : res;
}

/** DELETE /api/s/<id>: only the browser that made the link has its key (x-bspice-key). Answers {"deleted": id}. This Cloudflare
 *  location's cached copy goes at once; other locations may still answer from their copy for up to a day (max-age). */
async function deleteLink(id, request, env, url) {
  if (!env.DB) return fail(503, 'not_set_up', 'Short links are not set up on this server.');
  if (!sameOrigin(request, url)) return fail(403, 'forbidden', 'Short links can only be deleted from the BetterSPICE web app.');
  if (await limited(env.RL_GET, ipKeyOf(request.headers.get('cf-connecting-ip') || 'unknown'))) {
    return fail(429, 'slow_down', 'Too many requests. Wait a minute.', { 'retry-after': '60' });
  }
  const key = (request.headers.get('x-bspice-key') || '').trim();
  const row = await env.DB.prepare('SELECT length(payload) AS n FROM shares WHERE id = ?1').bind(id).first();
  if (!row) return fail(404, 'not_found', NOT_FOUND);
  let kept = null;
  try { kept = await env.DB.prepare('SELECT key_hash FROM share_keys WHERE id = ?1').bind(id).first(); } catch { kept = null; }
  if (!kept) return fail(403, 'no_key', `This link was made before short links could be deleted, so it has no delete key. Ask for it to be deleted in an issue (${ISSUES}), or let it expire.`);
  if (!KEY_RE.test(key) || !sameText(await sha256Hex(key, 64), kept.key_hash)) {
    return fail(403, 'wrong_key', 'Only the browser that made this link can delete it.');
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE meta SET n = MAX(0, n - ?1) WHERE k = 'bytes'").bind(row.n || 0),
    env.DB.prepare('DELETE FROM shares WHERE id = ?1').bind(id),
    env.DB.prepare('DELETE FROM share_keys WHERE id = ?1').bind(id),
  ]);
  try { await caches.default.delete(new Request(new URL('/api/s/' + id, request.url).href)); } catch { /* no cache here */ }
  return json({ deleted: id });
}

/** Expire links older than EXPIRE_DAYS, drop counters of earlier days, recount the stored bytes. Once a day at most
 *  (a row in meta remembers the day), unless `force`. */
async function cleanUp(env, force = false) {
  if (!env.DB) return;
  const day = new Date().toISOString().slice(0, 10);
  const today = Number(day.replace(/-/g, ''));
  if (!force) {
    const r = await env.DB.prepare("UPDATE meta SET n = ?1 WHERE k = 'cleaned' AND n < ?1 RETURNING n").bind(today).first();
    if (!r) {
      const made = await env.DB.prepare("INSERT OR IGNORE INTO meta (k, n) VALUES ('cleaned', ?1) RETURNING n").bind(today).first();
      if (!made) return; // someone cleaned today already
    }
  }
  const cutoff = Math.floor(Date.now() / 1000) - num(env.EXPIRE_DAYS, 365) * 86400;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM shares WHERE created < ?1').bind(cutoff),
    env.DB.prepare('DELETE FROM quota WHERE day < ?1').bind(day),
    env.DB.prepare("UPDATE meta SET n = (SELECT COALESCE(SUM(length(payload)), 0) FROM shares) WHERE k = 'bytes'"),
  ]);
  // the delete keys of expired links (a database without the table yet has none)
  try { await env.DB.prepare('DELETE FROM share_keys WHERE created < ?1').bind(cutoff).run(); } catch { /* no share_keys yet */ }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    const m = request.method;
    try {
      const claude = await handleClaude(request, env, url);
      if (claude) return claude;
      if (p === '/api/s') {
        if (m === 'POST') return await createLink(request, env, url, ctx);
        return fail(405, 'method', 'Use POST to make a link.', { allow: 'POST' });
      }
      let r = /^\/api\/s\/([^/]+)$/.exec(p);
      if (r) {
        if (m !== 'GET' && m !== 'HEAD' && m !== 'DELETE') return fail(405, 'method', 'Use GET.', { allow: 'GET, HEAD, DELETE' });
        if (!ID_RE.test(r[1])) return fail(404, 'not_found', NOT_FOUND);
        if (m === 'DELETE') return await deleteLink(r[1], request, env, url);
        return await readLink(r[1], env, m === 'HEAD', ctx, request);
      }
      r = /^\/s\/([^/]+)\/?$/.exec(p);
      if (r) {
        if (m !== 'GET' && m !== 'HEAD') return fail(405, 'method', 'Use GET.', { allow: 'GET, HEAD' });
        if (!ID_RE.test(r[1])) return fail(404, 'not_found', NOT_FOUND);
        if (isPreviewBot(request.headers.get('user-agent'))) {
          return new Response(m === 'HEAD' ? null : sharePage(r[1]), { headers: { ...BASE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
        }
        return new Response(null, { status: 302, headers: { ...BASE_HEADERS, location: `/#s=${r[1]}`, 'cache-control': 'no-store' } });
      }
      if (p.startsWith('/api/')) return fail(404, 'not_found', 'No such address.');
      return fail(404, 'not_found', 'No such file.');
    } catch {
      return fail(500, 'error', 'Something went wrong on the server.');
    }
  },

  /** The daily cron (when the account has a workers.dev subdomain, which cron triggers need). */
  async scheduled(event, env) { await cleanUp(env, true); },
};
