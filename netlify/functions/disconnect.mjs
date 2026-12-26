import { cookie, revoke, session, users } from '../lib/core.mjs';

export default async req => {
  const id = session.read(req), { origin } = new URL(req.url);
  if (!id || req.headers.get('origin') !== origin) return new Response('Not allowed', { status: 403 });
  await revoke(id).catch(e => console.error('revoke failed', e.message));
  await users.remove(id);
  return Response.json({ ok: true }, { headers: { 'set-cookie': cookie('ls_session', '', 0) } });
};
export const config = { path: '/api/disconnect', method: 'POST' };
