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

npm run site:build

# Uploads dist-site plus netlify/functions from this repo.
# --dir is the publish folder from netlify.toml. Functions are picked up
# because this command runs at the repository root.
npx --yes netlify-cli deploy --prod --site "$SITE_ID" --dir dist-site
