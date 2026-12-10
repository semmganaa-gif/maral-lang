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
async function handle(req, env) {
  const url = new URL(req.url), path = url.pathname.replace(/\/+$/, ''), origin = req.headers.get('Origin') || '', now = Date.now();
  if (req.method === 'GET' && path.endsWith('/key')) return { key: (await vapid(env)).pub };
  if (req.method !== 'POST') return { error: 'not found', status: 404 };
  if (!/^https:\/\/[^/]+$/.test(origin) || (env.ORIGIN && env.ORIGIN !== origin)) return { error: 'origin', status: 403 };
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

export default {
  async fetch(req, env) {
    const cors = { 'Access-Control-Allow-Origin': env.ORIGIN || '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let out; try { out = await handle(req, env) } catch (e) { out = { error: 'server', status: 500 } }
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
