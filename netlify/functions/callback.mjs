import { cookie, ensureWebhook, same, session, tokenRequest, users } from '../lib/core.mjs';

export default async req => {
  const url = new URL(req.url), q = url.searchParams;
  const go = (problem, extra = []) => {
    const h = new Headers({ location: `${url.origin}/connected.html${problem ? `?problem=${problem}` : ''}`, 'cache-control': 'no-store' });
    [cookie('ls_state', '', 0), ...extra].forEach(c => h.append('set-cookie', c));
    return new Response(null, { status: 302, headers: h });
  };
  const state = /(?:^|;\s*)ls_state=([\w-]+)/.exec(req.headers.get('cookie') || '')?.[1];
  if (!state || !same(state, q.get('state') || '')) return go('expired');
  if (q.get('error') || !q.get('code')) return go('declined');
  const scope = (q.get('scope') || '').split(',');
  if (!scope.includes('activity:write') || !scope.some(s => s.startsWith('activity:read'))) return go('scope');
  let t;
  try { t = await tokenRequest({ grant_type: 'authorization_code', code: q.get('code') }); }
  catch (e) { console.error('connect failed', e.status, e.body); return go(e.status === 403 ? 'full' : 'strava'); }
  try { await ensureWebhook(url.origin); }
  catch (e) { console.error('webhook setup failed', e.status, e.body || e.message); return go('webhook'); }
  const old = await users.get(t.athlete.id);
  await users.put(t.athlete.id, { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at, since: old?.since || Math.floor(Date.now() / 1000) });
  return go('', [cookie('ls_session', session.make(t.athlete.id), 30 * 86400)]);
};
export const config = { path: '/callback', method: 'GET' };
