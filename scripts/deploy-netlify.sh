#!/usr/bin/env bash
# Production deploy for https://leftoffai.com
# Requires NETLIFY_AUTH_TOKEN. Does not print the token.
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ -z "${NETLIFY_AUTH_TOKEN:-}" ]]; then
  echo "Set NETLIFY_AUTH_TOKEN to a Netlify personal access token." >&2
  exit 1
fi

SITE_ID="${NETLIFY_SITE_ID:?Set NETLIFY_SITE_ID to your Netlify site id}"

# Copy that depends on a specific leftoff-ai release is wrapped in
# <!--V040:ON-->...<!--V040:OFF-->...<!--V040:END--> markers. Choose it explicitly.
# Run this from a deploy copy: the gate rewrites site/ in place.
case "${LEFTOFF_V040:-}" in
  on|off) node scripts/gate-copy.mjs "$LEFTOFF_V040" site ;;
  *) echo "Set LEFTOFF_V040=on (0.4.0 is live and tested) or off." >&2; exit 1 ;;
esac

# The Pro monthly / yearly tier stays hidden unless LEFTOFF_PRO_MONTHLY=on and the live links are set.
case "${LEFTOFF_PRO_MONTHLY:-off}" in
  on|off) node scripts/gate-copy.mjs "${LEFTOFF_PRO_MONTHLY:-off}" site --gate PROMONTH ;;
  *) echo "LEFTOFF_PRO_MONTHLY must be on or off." >&2; exit 1 ;;
esac

npm run site:build
node scripts/gate-copy.mjs check dist-site

# Uploads dist-site plus netlify/functions from this repo.
# --dir is the publish folder from netlify.toml. Functions are picked up
# because this command runs at the repository root.
npx --yes netlify-cli deploy --prod --site "$SITE_ID" --dir dist-site
