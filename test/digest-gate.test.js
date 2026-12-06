import assert from 'node:assert/strict'
import test from 'node:test'
import { PRICING_URL, decideDelivery } from '../src/lib/digest.js'

const now = Date.parse('2026-08-15T00:00:00Z')

function activeTeam(extra = {}) {
  return { plan: 'team', team: { status: 'active', graceUntil: null, compUntil: null, ...extra } }
}

test('scheduled delivery waits for an active Team plan', () => {
  const missing = decideDelivery({ hasLicense: false, now })
  assert.equal(missing.deliver, false)
  assert.match(missing.message, new RegExp(PRICING_URL.replace(/[/.#]/g, '\\$&')))

  const rejected = decideDelivery({ httpStatus: 401, body: '{"error":"unauthorized"}', now })
  assert.equal(rejected.deliver, false)
  assert.match(rejected.message, /not an active Team plan/)

  const pro = decideDelivery({ httpStatus: 200, body: JSON.stringify({ plan: 'pro', team: null }), now })
  assert.equal(pro.deliver, false)

  const canceled = decideDelivery({
    httpStatus: 200,
    body: JSON.stringify({ plan: 'team', team: { status: 'canceled', graceUntil: '2020-01-01T00:00:00Z', compUntil: null } }),
    now,
  })
  assert.equal(canceled.deliver, false)

  const active = decideDelivery({ httpStatus: 200, body: JSON.stringify(activeTeam()), now })
  assert.equal(active.deliver, true)
  assert.equal(active.warn, false)

  const comp = decideDelivery({
    httpStatus: 200,
    body: JSON.stringify({ plan: 'team', team: { status: 'comp', compUntil: '2027-01-01T00:00:00Z', graceUntil: null } }),
    now,
  })
  assert.equal(comp.deliver, true)

  const grace = decideDelivery({
    httpStatus: 200,
    body: JSON.stringify({ plan: 'team', team: { status: 'past_due', graceUntil: '2026-08-20T00:00:00Z', compUntil: null } }),
    now,
  })
  assert.equal(grace.deliver, true)
})

test('an unreachable Team endpoint still delivers', () => {
  for (const input of [
    { networkError: true },
    { httpStatus: 0 },
    { httpStatus: 500, body: 'unavailable' },
    { httpStatus: 503, body: '' },
  ]) {
    const decision = decideDelivery({ ...input, now })
    assert.equal(decision.deliver, true, JSON.stringify(input))
    assert.equal(decision.warn, true)
    assert.match(decision.message, /Delivering anyway/)
  }
  const notFound = decideDelivery({ httpStatus: 404, body: '', now })
  assert.equal(notFound.deliver, false)
})
