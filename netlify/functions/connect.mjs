import crypto from 'node:crypto';
import { SITE, clientId, configured, cookie } from '../lib/core.mjs';

export default async req => {
  const { origin } = new URL(req.url);
  if (!configured()) return Response.redirect(`${origin}/connected.html?problem=setup`, 302);
  const state = crypto.randomBytes(18).toString('base64url');
  const q = new URLSearchParams({ client_id: clientId(), redirect_uri: `${origin}/callback`, response_type: 'code', approval_prompt: 'auto', scope: 'activity:read,activity:write', state });
  return new Response(null, { status: 302, headers: { location: `${SITE()}/oauth/authorize?${q}`, 'set-cookie': cookie('ls_state', state, 900), 'cache-control': 'no-store' } });
};
export const config = { path: '/connect', method: 'GET' };
