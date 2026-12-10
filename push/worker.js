// Мэдэгдлийн сервер (Cloudflare Worker) — a small relay that delivers the app's reminders as Web Push.
//
// The phone works out its own reminders (time, title, text) and uploads the coming two weeks here; every minute this
// Worker sends the ones that are due to that phone's push subscription, so they arrive while the app is closed.
//
// Needs: a KV namespace bound as `KV`, and a Cron Trigger `* * * * *`. Nothing else has to be set: the VAPID key pair
// is created on first use and kept in KV. Optional variables: ORIGIN (only this site may register, e.g.
// https://name.github.io) and SUBJECT (VAPID contact, a mailto: or https: address; the app's site is used otherwise).
//
// KV keys: `vapid` (key pair), `idx` (list of device ids), `d:<id>` (one phone: subscription + reminders).
//
// The same Worker also keeps the app's cloud copy («Синк»), when a D1 database is bound as `DB`. Everything stored
// there was encrypted on the device with a key made from her recovery code, which never reaches this Worker: it sees
// an account id, a login token and unreadable records, and cannot tell a diary from a word list. Tables are created on
// first use. Optional variable: ACCOUNTS (how many recovery codes may exist here; 50 if not set).

const enc = new TextEncoder();
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ub64 = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const join = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length } return o };

// Only real push services may be called, so the Worker cannot be pointed at other hosts.
const PUSH_HOST = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const ID = /^[A-Za-z0-9_-]{20,64}$/;
const MAX_DEVICES = 20, MAX_ITEMS = 300, DAY = 864e5;

/* ---------- VAPID (RFC 8292) ---------- */
async function vapid(env) {
  let v = await env.KV.get('vapid', 'json');
  if (!v) {
    const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    v = { jwk: await crypto.subtle.exportKey('jwk', k.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', k.publicKey)) };
    await env.KV.put('vapid', JSON.stringify(v));
  }
  return v;
}
async function vapidAuth(v, endpoint, subject, now) {
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}

/* ---------- message encryption (RFC 8291, aes128gcm) ---------- */
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
export async function encrypt(sub, text) {
  const ua = ub64(sub.keys.p256dh), auth = ub64(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, secret, join(enc.encode('WebPush: info\0'), ua, as), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(enc.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, as.length]), as, data);   // header: salt, record size 4096, key id = our public key
}

/* ---------- sending ---------- */
// The payload is in the declarative Web Push form, which newer iOS shows by itself; the app's service worker reads the same JSON.
const payload = it => JSON.stringify({ web_push: 8030, notification: { title: it.title, body: it.body || '', navigate: it.url, tag: it.tag || undefined, silent: false } });
async function send(env, dev, it, now) {
  const v = await vapid(env);
  const r = await fetch(dev.sub.endpoint, {
    method: 'POST',
    headers: { TTL: '3600', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      Authorization: await vapidAuth(v, dev.sub.endpoint, env.SUBJECT || dev.origin, now) },
    body: await encrypt(dev.sub, payload(it)),
  });
  return r.status;
}
const gone = s => s === 404 || s === 410;   // the phone has unsubscribed: forget it
async function forget(env, id) {
  await env.KV.delete('d:' + id);
  const idx = (await env.KV.get('idx', 'json')) || [];
  if (idx.includes(id)) await env.KV.put('idx', JSON.stringify(idx.filter(x => x !== id)));
}

/* ---------- requests from the app ---------- */
const str = (x, n) => typeof x === 'string' ? x.slice(0, n) : '';
function clean(body, origin, now) {
  const s = body.sub || {};
  let host = ''; try { const u = new URL(s.endpoint); if (u.protocol === 'https:') host = u.hostname } catch (e) {}
  if (!ID.test(body.id || '') || !PUSH_HOST.test(host) || !s.keys || !s.keys.p256dh || !s.keys.auth) return null;
  const items = (Array.isArray(body.items) ? body.items : []).filter(i => i && Number.isFinite(i.at) && i.at > now - 36e5 && i.at < now + 21 * DAY && str(i.title, 1))
    .slice(0, MAX_ITEMS).map(i => ({ at: Math.floor(i.at / 6e4) * 6e4, title: str(i.title, 120), body: str(i.body, 400), tag: str(i.tag, 64), url: str(i.url, 300).startsWith(origin + '/') ? str(i.url, 300) : origin + '/' }))
    .sort((a, b) => a.at - b.at);
  return { sub: { endpoint: s.endpoint, keys: { p256dh: str(s.keys.p256dh, 200), auth: str(s.keys.auth, 100) } }, items, origin, t: now };
}
// The app's own site, or a copy of the app opened on the same computer while it is being worked on.
const okOrigin = (o, env) => env.ORIGIN ? env.ORIGIN === o : /^https:\/\/[^/]+$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
async function handle(req, env) {
  const url = new URL(req.url), path = url.pathname.replace(/\/+$/, ''), origin = req.headers.get('Origin') || '', now = Date.now();
  if (/\/s\/(open|pull|push|part\/[^/]+)$/.test(path)) return okOrigin(origin, env) ? sync(req, env, path, now) : { error: 'origin', status: 403 };
  if (req.method === 'GET' && path.endsWith('/key')) return { key: (await vapid(env)).pub };
  if (req.method !== 'POST') return { error: 'not found', status: 404 };
  if (!okOrigin(origin, env)) return { error: 'origin', status: 403 };
  let body; try { body = await req.json() } catch (e) { return { error: 'json', status: 400 } }
  if (!ID.test(body.id || '')) return { error: 'id', status: 400 };
  if (path.endsWith('/sync')) {
    const dev = clean(body, origin, now);
    if (!dev) return { error: 'subscription', status: 400 };
    const idx = (await env.KV.get('idx', 'json')) || [];
    if (!idx.includes(body.id)) {
      if (idx.length >= MAX_DEVICES) return { error: 'full', status: 429 };
      await env.KV.put('idx', JSON.stringify([...idx, body.id]));
    }
    await env.KV.put('d:' + body.id, JSON.stringify(dev));
    return { ok: true, n: dev.items.length };
  }
  if (path.endsWith('/test')) {
    const dev = await env.KV.get('d:' + body.id, 'json');
    if (!dev) return { error: 'unknown device', status: 404 };
    const status = await send(env, dev, { title: str(body.title, 120) || '🔔', body: str(body.body, 400), url: dev.origin + '/', tag: 'test' }, now);
    if (gone(status)) await forget(env, body.id);
    return { ok: status >= 200 && status < 300, push: status };
  }
  if (path.endsWith('/off')) { await forget(env, body.id); return { ok: true } }
  return { error: 'not found', status: 404 };
}

/* ---------- cloud copy («Синк») ---------- */
// acct: one row per recovery code. rec: one row per stored thing, `seq` = the account's change counter when it was last
// written, so a device asks only for what changed since it last looked. part: the pieces of a thing too big for one row.
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS acct(id TEXT PRIMARY KEY, auth TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, born INTEGER NOT NULL, seen INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS rec(acct TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(acct, k))',
  'CREATE INDEX IF NOT EXISTS rec_seq ON rec(acct, seq)',
  'CREATE TABLE IF NOT EXISTS part(acct TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, n INTEGER NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(acct, k))',
];
const RID = /^[A-Za-z0-9_-]{22}$/, TOK = /^[A-Za-z0-9_-]{8}$/, PID = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{8}\.\d{1,2}$/, AUTH = /^Bearer ([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
const MAX_ACCOUNTS = 50, MAX_RECS = 3000, MAX_V = 260000, MAX_PUSH = 20, MAX_PART = 1900000, MAX_PARTS = 150, MAX_PART_BYTES = 60e6, PAGE = 900000;
let schema = null;                                             // once per running copy of the Worker
const ready = env => schema || (schema = env.DB.batch(SCHEMA.map(q => env.DB.prepare(q))).catch(e => { schema = null; throw e }));
const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');

async function sync(req, env, path, now) {
  if (!env.DB) return { error: 'no database', status: 501 };
  const m = AUTH.exec(req.headers.get('Authorization') || '');
  if (!m) return { error: 'auth', status: 401 };
  const id = m[1], auth = await sha(m[2]), DB = env.DB;
  await ready(env);
  const acct = await DB.prepare('SELECT auth, seq FROM acct WHERE id=?1').bind(id).first();
  if (acct && acct.auth !== auth) return { error: 'auth', status: 403 };

  // a piece of a big record: sent and fetched as plain text, one per request
  const pid = (/\/part\/([^/]+)$/.exec(path) || [])[1];
  if (pid) {
    if (!acct) return { error: 'unknown', status: 404 };
    if (!PID.test(pid)) return { error: 'id', status: 400 };
    if (req.method === 'GET') {
      const p = await DB.prepare('SELECT v FROM part WHERE acct=?1 AND k=?2').bind(id, pid).first();
      return p ? { raw: p.v } : { error: 'gone', status: 404 };
    }
    if (req.method !== 'PUT') return { error: 'not found', status: 404 };
    const v = await req.text();
    if (!v || v.length > MAX_PART || /[^A-Za-z0-9_-]/.test(v)) return { error: 'size', status: 413 };
    const use = await DB.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(n),0) AS b FROM part WHERE acct=?1 AND k<>?2').bind(id, pid).first();
    if (use.c >= MAX_PARTS || use.b + v.length > MAX_PART_BYTES) return { error: 'full', status: 413 };
    await DB.prepare('INSERT INTO part(acct,k,v,n,t) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(acct,k) DO UPDATE SET v=excluded.v, n=excluded.n, t=excluded.t').bind(id, pid, v, v.length, now).run();
    return { ok: true };
  }

  if (req.method !== 'POST') return { error: 'not found', status: 404 };
  let body; try { body = await req.json() } catch (e) { return { error: 'json', status: 400 } }
  if (!body || typeof body !== 'object') return { error: 'json', status: 400 };

  if (path.endsWith('/open')) {                                // is this code known here? with `create`, start it
    if (acct) { await DB.prepare('UPDATE acct SET seen=?2 WHERE id=?1').bind(id, now).run(); return { ok: true, seq: acct.seq } }
    if (!body.create) return { error: 'unknown', status: 404 };
    const n = await DB.prepare('SELECT COUNT(*) AS c FROM acct').first();
    if (n.c >= (+env.ACCOUNTS || MAX_ACCOUNTS)) return { error: 'full', status: 429 };
    await DB.prepare('INSERT INTO acct(id,auth,seq,born,seen) VALUES(?1,?2,0,?3,?3)').bind(id, auth, now).run();
    return { ok: true, seq: 0, made: true };
  }
  if (!acct) return { error: 'unknown', status: 404 };

  if (path.endsWith('/pull')) {                                // what changed after `since` (and after record `after` within it), oldest first, about PAGE characters at a time
    const since = Number.isInteger(body.since) && body.since >= 0 ? body.since : 0, after = RID.test(body.after || '') ? body.after : '';
    const r = await DB.prepare(`SELECT k, v, seq FROM (
        SELECT k, v, seq, SUM(length(v)) OVER (ORDER BY seq, k ROWS UNBOUNDED PRECEDING) AS tot
        FROM rec WHERE acct=?1 AND (seq>?2 OR (?3<>'' AND seq=?2 AND k>?3)) ORDER BY seq, k LIMIT 200
      ) WHERE tot<=?4 OR tot=length(v) ORDER BY seq, k`).bind(id, since, after, PAGE).all();
    return { seq: acct.seq, rows: r.results };
  }

  if (path.endsWith('/push')) {
    // Each record says which version it replaces (`base`: that record's seq, 0 = new). If another device got there
    // first the record is refused and comes back under `conflict`, and the app merges the two before trying again.
    const recs = Array.isArray(body.recs) ? body.recs : [];
    if (!recs.length || recs.length > MAX_PUSH) return { error: 'count', status: 400 };
    for (const r of recs) if (!r || !RID.test(r.k || '') || typeof r.v !== 'string' || !r.v || r.v.length > MAX_V || /[^A-Za-z0-9_.-]/.test(r.v)
      || !Number.isInteger(r.base) || r.base < 0 || !(r.keep === '' || TOK.test(r.keep || ''))) return { error: 'record', status: 400 };
    if (new Set(recs.map(r => r.k)).size !== recs.length) return { error: 'record', status: 400 };
    const fresh = recs.filter(r => !r.base).length;
    if (fresh) { const n = await DB.prepare('SELECT COUNT(*) AS c FROM rec WHERE acct=?1').bind(id).first(); if (n.c + fresh > MAX_RECS) return { error: 'full', status: 413 } }
    const st = [DB.prepare('UPDATE acct SET seq=seq+1, seen=?2 WHERE id=?1').bind(id, now)];
    for (const r of recs) {
      st.push(r.base
        ? DB.prepare('UPDATE rec SET v=?3, seq=(SELECT seq FROM acct WHERE id=?1) WHERE acct=?1 AND k=?2 AND seq=?4').bind(id, r.k, r.v, r.base)
        : DB.prepare('INSERT INTO rec(acct,k,v,seq) SELECT ?1,?2,?3,seq FROM acct WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM rec WHERE acct=?1 AND k=?2)').bind(id, r.k, r.v));
      // once the record is in, the pieces of its earlier versions are no longer needed
      st.push(DB.prepare(`DELETE FROM part WHERE acct=?1 AND k>=?2||'.' AND k<?2||'/' AND substr(k,24,8)<>?3
        AND EXISTS(SELECT 1 FROM rec WHERE acct=?1 AND k=?2 AND seq=(SELECT seq FROM acct WHERE id=?1))`).bind(id, r.k, r.keep));
    }
    const out = await DB.batch(st), seq = acct.seq + 1, ok = [], conflict = [];
    recs.forEach((r, i) => (out[1 + 2 * i].meta.changes ? ok : conflict).push(r.k));
    return { seq, ok, conflict };
  }
  return { error: 'not found', status: 404 };
}

export default {
  async fetch(req, env) {
    const cors = { 'Access-Control-Allow-Origin': env.ORIGIN || '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let out; try { out = await handle(req, env) } catch (e) { out = { error: 'server', status: 500 } }
    if (typeof out.raw === 'string') return new Response(out.raw, { headers: { ...cors, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
    const { status = 200, ...json } = out;
    return new Response(JSON.stringify(json), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  },
  // Every minute: send what became due in the minute that just ended. Reminder times are whole minutes, so each one is sent once.
  async scheduled(ctrl, env, ctx) {
    const T = Math.floor(ctrl.scheduledTime / 6e4) * 6e4;
    const idx = (await env.KV.get('idx', 'json')) || [];
    await Promise.allSettled(idx.map(async id => {
      const dev = await env.KV.get('d:' + id, 'json');
      if (!dev) return;
      const last = dev.items.length ? dev.items[dev.items.length - 1].at : 0;
      if (Math.max(last, dev.t) < T - 45 * DAY) return forget(env, id);            // nothing planned for a long time
      for (const it of dev.items) if (it.at > T - 6e4 && it.at <= T) { if (gone(await send(env, dev, it, T))) return forget(env, id) }
    }));
  },
};
