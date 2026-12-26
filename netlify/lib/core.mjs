import crypto from 'node:crypto';
import { getStore } from '@netlify/blobs';
import LoopScore from '../../site/loop.js';

const env = k => process.env[k] || '';
export const SITE = () => env('STRAVA_SITE') || 'https://www.strava.com';
export const API = () => env('STRAVA_API') || 'https://www.strava.com/api/v3';
export const configured = () => !!(env('STRAVA_CLIENT_ID') && env('STRAVA_CLIENT_SECRET'));
export const clientId = () => env('STRAVA_CLIENT_ID');
export const MARK = 'Loop Score';
const RUNS = ['Run', 'TrailRun'];

// Separate keys for each job, all derived from the client secret, so there is nothing else to set up.
const key = use => Buffer.from(crypto.hkdfSync('sha256', env('STRAVA_CLIENT_SECRET'), 'loop-score', use, 32));
export const hookSecret = () => key('webhook path').toString('hex').slice(0, 40);
export const same = (a, b) => { const h = x => crypto.createHash('sha256').update(String(x)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };

const seal = o => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key('storage'), iv); return Buffer.concat([iv, c.update(JSON.stringify(o)), c.final(), c.getAuthTag()]).toString('base64'); };
const open = s => { const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key('storage'), b.subarray(0, 12)); d.setAuthTag(b.subarray(-16)); return JSON.parse(Buffer.concat([d.update(b.subarray(12, -16)), d.final()])); };

const store = name => getStore({ name, consistency: 'strong' });
export const users = {
  async get(id) { const s = await store('athletes').get(String(id)); if (!s) return null; try { return open(s); } catch { return null; } },
  put: (id, u) => store('athletes').set(String(id), seal(u)),
  async remove(id) {
    await store('athletes').delete(String(id));
    const done = store('done'), { blobs } = await done.list({ prefix: `${id}/` });
    await Promise.all(blobs.map(b => done.delete(b.key)));
  },
};

// A signed cookie holding only the athlete id
const sign = v => crypto.createHmac('sha256', key('session')).update(v).digest('base64url');
export const session = {
  make: id => { const v = `${id}.${Math.floor(Date.now() / 1000) + 30 * 86400}`; return `${v}.${sign(v)}`; },
  read: req => { const m = /(?:^|;\s*)ls_session=(\d+)\.(\d+)\.([\w-]+)/.exec(req.headers.get('cookie') || ''); return m && same(m[3], sign(`${m[1]}.${m[2]}`)) && +m[2] > Date.now() / 1000 ? m[1] : null; },
};
export const cookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

export class StravaError extends Error { constructor(status, body) { super(`Strava ${status}`); this.status = status; this.body = body; } }
async function request(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(9000) }), t = await r.text();
  if (!r.ok) throw new StravaError(r.status, t.slice(0, 300));
  return t ? JSON.parse(t) : null;
}
const form = o => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });
export const tokenRequest = o => request(`${SITE()}/oauth/token`, form({ client_id: clientId(), client_secret: env('STRAVA_CLIENT_SECRET'), ...o }));

export async function accessToken(id) {
  let u = await users.get(id);
  if (!u) return null;
  if (u.expires_at > Date.now() / 1000 + 300) return u.access_token;
  try {
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: u.refresh_token });
    // Strava may replace the refresh token, and then the old one stops working at once
    await users.put(id, { ...u, access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at });
    return t.access_token;
  } catch (e) {
    const now = await users.get(id);           // another run may have refreshed it a moment ago
    if (now && now.refresh_token !== u.refresh_token) return now.access_token;
    throw e;
  }
}
export async function strava(id, path, opts = {}) {
  const token = await accessToken(id);
  if (!token) throw new StravaError(401, 'not connected');
  return request(API() + path, { ...opts, headers: { authorization: `Bearer ${token}`, ...opts.headers } });
}
export const revoke = async id => {
  const token = await accessToken(id);
  if (token) await request(`${SITE()}/oauth/deauthorize`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
};

export function decode(s) {
  const out = []; let i = 0, a = 0, o = 0;
  const next = () => { let r = 0, k = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << k; k += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < s.length) { a += next(); o += next(); out.push([a / 1e5, o / 1e5]); }
  return out;
}
export const eligible = a => RUNS.includes(a.sport_type) && !a.trainer && !a.manual;
export const line = r => [`${MARK} ${Math.round(r.score)}/100`, ...r.badges.slice(0, 3)].join(' · ');

/** Score one new activity and add the line if there is a loop. Returns what happened. */
export async function handle(athlete, activity) {
  const u = await users.get(athlete);
  if (!u) return 'not connected';
  const done = store('done'), k = `${athlete}/${activity}`;
  if (!(await done.set(k, '1', { onlyIfNew: true })).modified) return 'already handled';
  try {
    const a = await strava(athlete, `/activities/${activity}`);
    if (!eligible(a)) return 'not an outdoor run';
    if (Date.parse(a.start_date) / 1000 < u.since - 86400) return 'older than the connection';
    const poly = a.map?.polyline || a.map?.summary_polyline;
    if (!poly) return 'no map';
    const r = LoopScore.scoreRoute(decode(poly));
    if (!r.isLoop) return 'no loop';
    const old = (a.description || '').trimEnd();
    if (old.includes(MARK)) return 'already has a score';
    await strava(athlete, `/activities/${activity}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description: (old ? old + '\n\n' : '') + line(r) }) });
    return 'scored';
  } catch (e) {
    await done.delete(k);
    throw e;
  }
}

/** Ask Strava to tell this site about new activities. Runs when someone connects; does nothing if already set up. */
export async function ensureWebhook(origin) {
  const auth = { client_id: clientId(), client_secret: env('STRAVA_CLIENT_SECRET') };
  const url = `${origin}/hook/${hookSecret()}`;
  const list = await request(`${API()}/push_subscriptions?${new URLSearchParams(auth)}`);
  if (list.some(s => s.callback_url === url)) return;
  for (const s of list) await request(`${API()}/push_subscriptions/${s.id}?${new URLSearchParams(auth)}`, { method: 'DELETE' });
  await request(`${API()}/push_subscriptions`, form({ ...auth, callback_url: url, verify_token: hookSecret() }));
}
