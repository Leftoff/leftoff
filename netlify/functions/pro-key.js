import { getStore } from '@netlify/blobs'
import { handleProKey } from '../../src/lib/stripe-license.js'

export const config = { path: '/api/pro/key' }

export default async function proKey(req) {
  return handleProKey(req, {
    store: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
  })
}
