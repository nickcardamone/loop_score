import { handle, hookSecret, same, users } from '../lib/core.mjs';

// Strava calls this when a connected runner uploads or edits something. It must answer within two seconds, so the work happens after the reply.
export default async (req, context) => {
  const url = new URL(req.url);
  if (!same(context.params.secret, hookSecret())) return new Response('Not found', { status: 404 });
  if (req.method === 'GET') {
    if (!same(url.searchParams.get('hub.verify_token') || '', hookSecret())) return new Response('Forbidden', { status: 403 });
    return Response.json({ 'hub.challenge': url.searchParams.get('hub.challenge') });
  }
  const e = await req.json().catch(() => null);
  const work = async () => {
    if (e?.object_type === 'athlete' && String(e.updates?.authorized) === 'false') return users.remove(e.owner_id);
    const visible = e?.aspect_type === 'create' || (e?.aspect_type === 'update' && String(e.updates?.private) === 'false');
    if (e?.object_type === 'activity' && visible) {
      for (let i = 0; ; i++) {
        try { console.log(await handle(e.owner_id, e.object_id)); return; }
        catch (err) { if (i === 2 || [401, 403, 429].includes(err.status)) { console.error('could not score', err.message); return; } await new Promise(r => setTimeout(r, 1500)); }
      }
    }
  };
  context.waitUntil(work().catch(err => console.error('event failed', err.message)));
  return new Response('ok');
};
export const config = { path: '/hook/:secret', method: ['GET', 'POST'] };
