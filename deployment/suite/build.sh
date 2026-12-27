#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# Cloudflare copies only this template directory. Fetch the full public release
# so the three apps, shared packages and source offer use the same release.
revision=11ecbe18ca0413927aceac09c1db6e8b4caae3cc
repo=https://github.com/benf2004/phooey-finance
git init -q source
git -C source fetch --depth=1 --no-tags "$repo.git" "$revision"
git -C source checkout -q --detach "$revision"

cd source
npm ci
npm --prefix apps/invoicer ci
npm --prefix apps/budget ci
VITE_BUDGET_SOURCE_URL="$repo/tree/$revision" npm run build:suite
