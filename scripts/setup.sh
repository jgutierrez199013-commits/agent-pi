#!/usr/bin/env sh
# Agent Pi — first-time setup on macOS/Linux.  sh scripts/setup.sh
set -e
repo="$(cd "$(dirname "$0")/.." && pwd)"

echo "Agent Pi setup"
node_v="$(node --version 2>/dev/null | sed 's/^v//')" || { echo "node not found; need 22.19+"; exit 1; }
major="${node_v%%.*}"; rest="${node_v#*.}"; minor="${rest%%.*}"
if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 19 ]; }; then
  echo "node $node_v is too old; need 22.19+ (https://nodejs.org)"; exit 1
fi
echo "  node $node_v OK"

echo "Running the test suite (no install needed)..."
( cd "$repo" && node --no-warnings --test --test-reporter=tap --experimental-strip-types "test/*.test.ts" \
    | grep -E '^# (tests|pass|fail)' )

if command -v pi >/dev/null 2>&1; then
  echo "  pi already installed"
else
  echo "Installing Pi (pi.dev)..."
  curl -fsSL https://pi.dev/install.sh | sh
fi

echo "Registering agent-pi with Pi..."
pi install "$repo"

cat <<'TXT'

Done.
  1. Run 'pi', then '/login' to authenticate Anthropic.
  2. On its first run it has no name. It will pick one.
  3. Shelly's rooms need hosts in souls/shelly/rooms.json (see rooms.example.json).
     Check with /rooms.
TXT
