#!/bin/sh
# Start the full Tuckdial demo on this machine (local test chain). Ctrl+C stops it.
set -e
cd "$(dirname "$0")"
for dir in contracts gateway web; do
  [ -d "$dir/node_modules" ] || (cd "$dir" && npm ci)
done
(cd contracts && npx hardhat build)
(cd web && npm run build)
cd gateway && exec npm run demo
