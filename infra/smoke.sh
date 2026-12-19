#!/usr/bin/env bash
# Does a server answer over HTTPS, keep a session, and stream an answer?
#   infra/smoke.sh https://your-domain
set -euo pipefail
site=${1:?Usage: infra/smoke.sh https://your-domain}
jar=$(mktemp)
trap 'rm -f "$jar"' EXIT
call() { curl --silent --show-error --fail-with-body --max-time 30 ${INSECURE:+--insecure} -b "$jar" -c "$jar" "$@"; }

call "$site/v1/health" && echo
call "$site/" | grep -q Veridair && echo "The front page loads"
call -H 'Content-Type: application/json' -o /dev/null "$site/v1/auth/register" -d "{
  \"email\": \"smoke-$(date +%s)@example.com\", \"name\": \"Smoke test\",
  \"password\": \"$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')\", \"workspace_name\": \"Smoke test\"}"
grep -q TRUE "$jar" && echo "The session cookie is for HTTPS only"
call --no-buffer -H 'Content-Type: application/json' "$site/v1/agent/chat" \
  -d '{"message": "How many sensors do we have?"}' | grep -q '"type":"done"' && echo "The agent answers"
