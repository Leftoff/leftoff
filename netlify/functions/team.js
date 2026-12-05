import { getStore } from '@netlify/blobs'
import { handleTeamHttp } from '../../src/lib/team-http.js'

export const config = {
  path: '/api/team',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}

export default async function team(req, context) {
  return handleTeamHttp(req, {
    store: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    secret: process.env.LEFTOFF_LICENSE_SECRET,
    ip: context?.ip,
  })
}
