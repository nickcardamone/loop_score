// Runs the website's server code against a pretend Strava. No real account is touched.  npm test
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
import { BlobsServer } from '@netlify/blobs/server';

const enc = pts => { let o = '', p = [0, 0]; for (const q of pts) { const c = q.map(v => Math.round(v * 1e5)); c.forEach((a, i) => { const d = a - p[i]; let v = d < 0 ? ~(d << 1) : d << 1; while (v >= 32) { o += String.fromCharCode((32 | v & 31) + 63); v >>= 5; } o += String.fromCharCode(v + 63); }); p = c; } return o; };
const oval = (a, b, laps = 1) => Array.from({ length: 200 * laps + 1 }, (_, i) => [40 + b * Math.sin(i * Math.PI / 100) / 111320, -75 + a * Math.cos(i * Math.PI / 100) / 85275]);
const out = Array.from({ length: 100 }, (_, i) => [40 + i * .0004, -75]);
const iso = d => new Date(Date.now() + d * 864e5).toISOString();
const act = (id, name, pts, x = {}) => ({ id, name, sport_type: 'Run', trainer: false, manual: false, start_date: iso(0), start_date_local: iso(0), description: '', map: { polyline: pts ? enc(pts) : '', summary_polyline: pts ? enc(pts) : '' }, ...x });
export const db = new Map([act(1, 'Big <b>oval</b>', oval(1900, 1200), { description: 'With Paul' }), act(2, 'Out and back', [...out, ...[...out].reverse()]), act(3, 'Track', oval(84, 37, 10)), act(4, 'Ride', oval(1900, 1200), { sport_type: 'Ride' }), act(5, 'Old', oval(1900, 1200), { start_date: iso(-30) }), act(6, 'Null description', oval(1900, 1200), { description: null })].map(a => [a.id, a]));
export const log = { puts: [], refresh: 0, subs: [], revoked: 0, failOnce: false }; let refresh = 'r0', live = 'a0', ttl = 21600;
const fake = http.createServer(async (q, r) => {
  let body = ''; for await (const c of q) body += c; const u = new URL(q.url, 'http://x'), f = new URLSearchParams(body), send = (o, s = 200) => { r.writeHead(s); r.end(o === null ? '' : JSON.stringify(o)); };
  if (u.pathname === '/oauth/authorize') { r.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?state=${u.searchParams.get('state')}&code=good&scope=read,activity:read,activity:write` }); return r.end(); }
  if (u.pathname === '/oauth/token') {
    if (f.get('grant_type') === 'authorization_code') return f.get('code') === 'full' ? send({}, 403) : send({ access_token: live, refresh_token: refresh, expires_at: Date.now() / 1e3 + ttl, athlete: { id: 77 } });
    if (f.get('refresh_token') !== refresh) return send({}, 400); log.refresh++; refresh = 'r' + log.refresh; live = 'a' + log.refresh; ttl = 21600; return send({ access_token: live, refresh_token: refresh, expires_at: Date.now() / 1e3 + ttl });
  }
  if (u.pathname === '/push_subscriptions') { if (q.method === 'GET') return send(log.subs); const cb = f.get('callback_url'), c = await fetch(`${cb}?hub.mode=subscribe&hub.challenge=abc&hub.verify_token=${f.get('verify_token')}`); if ((await c.json())['hub.challenge'] !== 'abc') return send({}, 400); log.subs.push({ id: 9, callback_url: cb }); return send({ id: 9 }); }
  if (q.headers.authorization !== `Bearer ${live}`) return send({}, 401);
  if (u.pathname === '/oauth/deauthorize') { log.revoked++; return send({}); }
  if (u.pathname === '/athlete/activities') return send([...db.values()].map(({ description, ...a }) => a));
  const a = db.get(+u.pathname.split('/').pop()); if (log.failOnce) { log.failOnce = false; return send({}, 500); }
  if (q.method === 'PUT') { const d = JSON.parse(body); log.puts.push([a.id, d]); Object.assign(a, d); } send(a);
}).listen(0); const fakeUrl = `http://localhost:${fake.address().port}`;

Object.assign(process.env, { STRAVA_CLIENT_ID: '1', STRAVA_CLIENT_SECRET: 'test-secret', STRAVA_SITE: fakeUrl, STRAVA_API: fakeUrl });
export const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-')); const blobs = new BlobsServer({ directory: dir, token: 't', port: 0 }), { port } = await blobs.start();
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}`, token: 't', siteID: 's' })).toString('base64');

const fns = await Promise.all(['connect', 'callback', 'hook', 'me', 'disconnect'].map(n => import(`../netlify/functions/${n}.mjs`))); export const waits = [];
const types = { html: 'text/html', js: 'text/javascript' };
const web = http.createServer(async (q, r) => {
  let body = ''; for await (const c of q) body += c; const u = new URL(q.url, `http://${q.headers.host}`);
  for (const f of fns) { const m = new RegExp('^' + f.config.path.replace(':secret', '(?<secret>[^/]+)') + '$').exec(u.pathname); if (!m || ![].concat(f.config.method).includes(q.method)) continue;
    const res = await f.default(new Request(u, { method: q.method, headers: q.headers, body: body || undefined }), { params: m.groups || {}, waitUntil: p => waits.push(p) }); r.writeHead(res.status, [...res.headers].map(([k, v]) => [k, v]).flat()); return r.end(Buffer.from(await res.arrayBuffer())); }
  const p = path.join('site', u.pathname === '/' ? 'index.html' : u.pathname); if (!fs.existsSync(p)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': types[p.split('.').pop()] }); r.end(fs.readFileSync(p));
}).listen(0); export const base = `http://localhost:${web.address().port}`;

const jar = {}; const get = async (p, o = {}) => { const r = await fetch(p.startsWith('http') ? p : base + p, { redirect: 'manual', ...o, headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...o.headers } }); if (new URL(r.url).host === new URL(base).host) for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/s); v ? jar[k] = v : delete jar[k]; } return r; };
const files = () => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')).join('\n');
const event = async e => { const r = await get(new URL(log.subs[0].callback_url).pathname, { method: 'POST', body: JSON.stringify(e) }); assert.equal(r.status, 200); await Promise.all(waits); };
const create = id => event({ object_type: 'activity', aspect_type: 'create', owner_id: 77, object_id: id });

export async function run() {
  assert.equal((await get('/api/me')).status, 401);
  assert.match((await get('/callback?code=good&state=forged&scope=activity:read,activity:write')).headers.get('location'), /problem=expired/);
  let a = await get('/connect'), b = await get(a.headers.get('location')); const cb = b.headers.get('location');
  a = await get(cb); assert.equal(a.headers.get('location'), base + '/connected.html'); assert.equal(log.subs.length, 1); assert.ok(a.headers.getSetCookie().every(c => /HttpOnly; Secure/.test(c)));
  assert.match((await get(cb)).headers.get('location'), /problem=expired/, 'a login link works once');
  const me = await (await get('/api/me')).json(); assert.equal(me.runs.length, 5); assert.ok(!('description' in me.runs[0]));
  assert.ok(!/a0|r0|test-secret/.test(files()), 'logins are encrypted at rest');
  await create(1); assert.match(db.get(1).description, /^With Paul\n\nLoop Score \d+\/100 · /); assert.deepEqual(Object.keys(log.puts[0][1]), ['description']);
  await create(1); for (const id of [2, 3, 4, 5]) await create(id); assert.equal(log.puts.length, 1, 'only the new loop is scored, and only once');
  log.failOnce = true; await create(6); assert.equal(log.puts.length, 2, 'a hiccup is retried'); assert.match(db.get(6).description, /^Loop Score/);
  await event({ object_type: 'activity', aspect_type: 'create', owner_id: 999, object_id: 1 }); assert.equal(log.puts.length, 2);
  assert.equal((await get('/hook/wrong', { method: 'POST', body: '{}' })).status, 404);
  const core = await import('../netlify/lib/core.mjs'); await core.users.put(77, { ...(await core.users.get(77)), expires_at: 1 }); assert.equal((await get('/api/me')).status, 200); assert.equal(log.refresh, 1); assert.equal((await core.users.get(77)).refresh_token, 'r1');
  assert.equal((await get('/api/me', { headers: { cookie: 'ls_session=77.9999999999.forged' } })).status, 401);
  for (const [q, p] of [['code=full&scope=activity:read,activity:write', 'full'], ['code=good&scope=read', 'scope'], ['error=access_denied', 'declined']]) { const s = new URL((await get('/connect')).headers.get('location')).searchParams.get('state'); assert.match((await get(`/callback?${q}&state=${s}`)).headers.get('location'), new RegExp('problem=' + p)); }
  assert.equal((await get('/api/disconnect', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await get('/api/disconnect', { method: 'POST', headers: { origin: base } })).status, 200); assert.equal(log.revoked, 1); assert.equal(await core.users.get(77), null); assert.equal((await get('/api/me')).status, 401);
  await create(1); assert.equal(log.puts.length, 2);
  console.log('All website checks passed');
}
if (!process.env.SERVE) { await run(); process.exit(0); } else console.log('READY', base);
