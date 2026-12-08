import { getStore } from '@netlify/blobs'
import { handleTeamHttp } from '../../src/lib/team-http.js'

export const config = {
  path: '/api/team',
  // Native Netlify rule: an edge-level flood guard only. The app limiter in team-http.js keeps
  // anonymous calls at 10 a minute per IP and signed admin calls at 60 a minute per license.
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}

export default async function team(req, context) {
  return handleTeamHttp(req, {
    store: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    secret: process.env.LEFTOFF_LICENSE_SECRET,
    ip: context?.ip,
  })
}
