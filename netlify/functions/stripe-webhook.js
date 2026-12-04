import { getStore } from '@netlify/blobs'
import { handleStripeWebhook } from '../../src/lib/stripe-license.js'

// Stripe sends checkout.session.completed here. The signature is checked against
// the raw body with STRIPE_WEBHOOK_SECRET, then a license key is minted with
// LEFTOFF_LICENSE_SECRET and stored under the checkout session id in the
// `leftoff-licenses` Blobs store. The thanks-pro page reads it from /api/pro/key.

export const config = { path: '/api/stripe/webhook' }

export default async function stripeWebhook(req) {
  return handleStripeWebhook(req, {
    store: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    licenseSecret: process.env.LEFTOFF_LICENSE_SECRET,
  })
}
