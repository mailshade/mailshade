#!/usr/bin/env bash
# scripts/test-webhook-fixture.sh — production smoke test for the
# deployed Polar webhook handler.
#
# Builds a signed fixture event with the dev machine's POLAR_WEBHOOK_SECRET,
# POSTs it to https://auth.mailshade.org/polar/webhook, and asserts that
# the response is HTTP 200 with the expected JSON shape:
#
#     { ok: true, eventType, founderCount, founderApplied, ... }
#
# Idempotency: each invocation generates a fresh orderId, then sends a
# matching `refund.created` event with `order_id` and no `product_id` so the
# founder counter is net-zero on the production ledger. Both requests
# must be 200 — the assertion runs on the create response (which is
# guaranteed to include founderCount because the product_id matches the
# Founders product).
#
# Requirements:
#   - jq, curl, openssl on PATH
#   - .env.local with POLAR_WEBHOOK_SECRET + POLAR_PRODUCT_FOUNDERS_ID
#   - apps/webhook/ deployed and reachable at $WEBHOOK_URL
#
# Override the target with WEBHOOK_URL=https://other.host/polar/webhook.
# Defaults to https://${MAILSHADE_AUTH_DOMAIN:-auth.mailshade.org}/polar/webhook.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [ -f .env.local ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env.local
  set +a
fi

: "${POLAR_WEBHOOK_SECRET:?POLAR_WEBHOOK_SECRET not set (expected in .env.local)}"
: "${POLAR_PRODUCT_FOUNDERS_ID:?POLAR_PRODUCT_FOUNDERS_ID not set (expected in .env.local)}"

WEBHOOK_URL="${WEBHOOK_URL:-https://${MAILSHADE_AUTH_DOMAIN:-auth.mailshade.org}/polar/webhook}"

for tool in jq curl openssl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "test-webhook-fixture.sh: missing required tool: $tool" >&2
    exit 2
  fi
done

# Strip the standard-webhooks prefix ("whsec_") if the secret carries one.
# Polar's signature spec hashes the raw secret bytes after the prefix.
SECRET_RAW="${POLAR_WEBHOOK_SECRET#whsec_}"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

NOW_SEC="$(date +%s)"
RUN_ID="fixture-$(date +%Y%m%dT%H%M%S)-$$-$RANDOM"

# sign_payload <message_id> <timestamp> <body>
#   Emits the v1 signature value (base64(HMAC-SHA256(secret, "${id}.${ts}.${body}"))).
sign_payload() {
  local id="$1" ts="$2" body="$3"
  local signed_content="${id}.${ts}.${body}"
  printf '%s' "$signed_content" \
    | openssl dgst -sha256 -mac HMAC -macopt "key:$SECRET_RAW" -binary \
    | openssl base64 -A
}

# Workspace files for the last response. post_event writes body + code
# here so the caller can read them without fragile output parsing.
LAST_BODY_FILE="$(mktemp)"
LAST_CODE_FILE="$(mktemp)"
trap 'rm -f "$LAST_BODY_FILE" "$LAST_CODE_FILE"' EXIT

# post_event <event_type> <order_id> <message_id>
#   Sends a signed event. Body lands in $LAST_BODY_FILE; HTTP code in
#   $LAST_CODE_FILE.
post_event() {
  local event_type="$1" order_id="$2" message_id="$3"
  local ts="$NOW_SEC"
  local body
  if [ "$event_type" = "refund.created" ]; then
    body=$(jq -nc \
      --arg type "$event_type" \
      --arg id "ref_${RUN_ID}" \
      --arg order_id "$order_id" \
      --arg created "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      '{ type: $type, data: { id: $id, order_id: $order_id, created_at: $created } }')
  else
    body=$(jq -nc \
      --arg type "$event_type" \
      --arg id "$order_id" \
      --arg pid "$POLAR_PRODUCT_FOUNDERS_ID" \
      --arg created "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      '{ type: $type, data: { id: $id, product_id: $pid, created_at: $created } }')
  fi
  local sig
  sig=$(sign_payload "$message_id" "$ts" "$body")

  curl -sS -o "$LAST_BODY_FILE" -w '%{http_code}' \
    -X POST "$WEBHOOK_URL" \
    -H 'Content-Type: application/json' \
    -H "Webhook-Id: $message_id" \
    -H "Webhook-Timestamp: $ts" \
    -H "Webhook-Signature: v1,${sig}" \
    --data-binary "$body" \
    --max-time 15 \
    > "$LAST_CODE_FILE"
}

# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------

echo "==> POST $WEBHOOK_URL"
echo "    runId=$RUN_ID  product=$POLAR_PRODUCT_FOUNDERS_ID"

CREATE_ORDER_ID="mailshade-fixture-${RUN_ID}-create"
CREATE_MSG_ID="msg_${RUN_ID}_create"
CANCEL_MSG_ID="msg_${RUN_ID}_refund"

echo ""
echo "==> step 1/2: order.created (delta +1) orderId=${CREATE_ORDER_ID}"
post_event 'order.created' "$CREATE_ORDER_ID" "$CREATE_MSG_ID"
CREATE_BODY="$(cat "$LAST_BODY_FILE")"
CREATE_CODE="$(cat "$LAST_CODE_FILE")"

echo "    response: $CREATE_BODY"
echo "    http: $CREATE_CODE"

if [ "$CREATE_CODE" != "200" ]; then
  echo "FAIL: expected HTTP 200 for order.created, got $CREATE_CODE" >&2
  exit 3
fi

assert_field() {
  local body="$1" jq_expr="$2" expected="$3" label="$4"
  local actual
  actual="$(printf '%s' "$body" | jq -r "$jq_expr" 2>/dev/null || echo '<jq-error>')"
  if [ "$actual" != "$expected" ]; then
    echo "FAIL[$label]: expected $jq_expr == \"$expected\", got \"$actual\"" >&2
    return 1
  fi
  echo "    ok: $label ($jq_expr == \"$expected\")"
}

assert_present() {
  local body="$1" jq_expr="$2" label="$3"
  local actual
  actual="$(printf '%s' "$body" | jq -r "$jq_expr" 2>/dev/null || echo '<jq-error>')"
  if [ -z "$actual" ] || [ "$actual" = "null" ] || [ "$actual" = "<jq-error>" ]; then
    echo "FAIL[$label]: expected $jq_expr to be present, got \"$actual\"" >&2
    return 1
  fi
  echo "    ok: $label ($jq_expr == \"$actual\")"
}

echo ""
echo "==> asserting create response shape"
assert_field "$CREATE_BODY" '.ok'          'true'           'ok=true'
assert_field "$CREATE_BODY" '.eventType'   'order.created'  'eventType=order.created'
assert_present "$CREATE_BODY" '.founderCount' 'founderCount present'

echo ""
echo "==> step 2/2: refund.created (delta -1 via order_id, no product_id) — net-zero cleanup"
post_event 'refund.created' "$CREATE_ORDER_ID" "$CANCEL_MSG_ID"
CANCEL_BODY="$(cat "$LAST_BODY_FILE")"
CANCEL_CODE="$(cat "$LAST_CODE_FILE")"

echo "    response: $CANCEL_BODY"
echo "    http: $CANCEL_CODE"

if [ "$CANCEL_CODE" != "200" ]; then
  echo "FAIL: expected HTTP 200 for refund.created, got $CANCEL_CODE" >&2
  exit 4
fi

assert_field "$CANCEL_BODY" '.ok' 'true' 'cancel.ok=true'
assert_field "$CANCEL_BODY" '.eventType' 'refund.created' 'refund.eventType=refund.created'

echo ""
echo "PASS — $WEBHOOK_URL responded 200 to a signed fixture event with the expected JSON shape."
