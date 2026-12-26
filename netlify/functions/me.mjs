import { eligible, session, strava, users } from '../lib/core.mjs';

// The signed-in runner's own recent runs, scored in their browser and not stored.
export default async req => {
  const id = session.read(req), none = { status: 401, headers: { 'cache-control': 'no-store' } };
  if (!id || !(await users.get(id))) return Response.json({}, none);
  try {
    const list = await strava(id, '/athlete/activities?per_page=30');
    return Response.json({ runs: list.filter(a => eligible(a) && a.map?.summary_polyline).map(a => ({ id: String(a.id), name: a.name, date: a.start_date_local.slice(0, 10), line: a.map.summary_polyline })) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) { return e.status === 401 || e.status === 400 ? Response.json({}, none) : Response.json({}, { status: 502 }); }
};
export const config = { path: '/api/me', method: 'GET' };
