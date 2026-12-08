import { getStore } from '@netlify/blobs'
import { handleProKey } from '../../src/lib/stripe-license.js'

// The Personal plan allows 2 code-based rate-limit rules per site. They protect /api/sync and
// /api/team. This endpoint keeps its app-level limit (10 a minute per IP) from src/lib/rate-limit.js.
export const config = { path: '/api/pro/key' }

export default async function proKey(req, context) {
  return handleProKey(req, {
    store: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    ip: context?.ip,
  })
}
