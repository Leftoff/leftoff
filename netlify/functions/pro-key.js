import { getStore } from '@netlify/blobs'
import { handleProKey } from '../../src/lib/stripe-license.js'

export const config = {
  path: '/api/pro/key',
  // Personal plan allows 2 code-based rules. Immediate 429s also come from src/lib/rate-limit.js.
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}

export default async function proKey(req, context) {
  return handleProKey(req, {
    store: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    ip: context?.ip,
  })
}
