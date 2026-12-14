#!/usr/bin/env bash
# Orbit Permit testnet demo: deploy, issue permit, approve, over-limit reject.
# $0 modal: Friendbot XLM only. Writes web/demo.json + prints tx hashes.
set -u
export PATH="$HOME/.cargo/bin:$HOME/workspace/tools/bin:$PATH"
cd "$(dirname "$0")/.."
ENDPOINT="https://api.example.com/weather"

stellar keys generate orbit-owner --network testnet --fund 2>/dev/null || true
stellar keys generate orbit-agent --network testnet --fund 2>/dev/null || true
OWNER=$(stellar keys address orbit-owner)
AGENT=$(stellar keys address orbit-agent)
echo "owner=$OWNER"
echo "agent=$AGENT"

(cd contracts/orbit-permit && stellar contract build) || exit 1
WASM=$(ls contracts/orbit-permit/target/wasm32v1-none/release/*.wasm | head -1)
echo "wasm=$WASM"

DEPLOY_OUT=$(stellar contract deploy --wasm "$WASM" --source-account orbit-owner --network testnet 2>&1)
echo "$DEPLOY_OUT"
CONTRACT=$(echo "$DEPLOY_OUT" | grep -oE 'C[A-Z2-7]{55}' | tail -1)
echo "contract=$CONTRACT"
[ -n "$CONTRACT" ] || exit 1

invoke() { # identity, args...
  local id="$1"; shift
  stellar contract invoke --id "$CONTRACT" --source-account "$id" --network testnet -- "$@" 2>&1
}

echo "--- issue permit: per-call 100, daily 150 ---"
ISSUE_OUT=$(invoke orbit-owner issue_permit --owner "$OWNER" --agent "$AGENT" \
  --per_call_cap 100 --daily_cap 150 --endpoints "[\"$ENDPOINT\"]")
echo "$ISSUE_OUT"

echo "--- spend 1: 100 (expect APPROVED) ---"
APPROVE_OUT=$(invoke orbit-agent authorize --agent "$AGENT" --endpoint "$ENDPOINT" --amount 100)
echo "$APPROVE_OUT"

echo "--- spend 2: 100 again (expect OVER LIMIT, rejected on-chain) ---"
REJECT_OUT=$(invoke orbit-agent authorize --agent "$AGENT" --endpoint "$ENDPOINT" --amount 100)
echo "$REJECT_OUT"

echo "--- usage ---"
invoke orbit-agent get_usage --agent "$AGENT"

tx_of() { echo "$1" | grep -oiE 'tx(hash)?[: ]+[0-9a-f]{64}|[0-9a-f]{64}' | grep -oE '[0-9a-f]{64}' | tail -1; }
cat > web/demo.json <<EOF
{
  "contract_id": "$CONTRACT",
  "owner": "$OWNER",
  "agent": "$AGENT",
  "agent_identity": "orbit-agent",
  "per_call_cap": 100,
  "daily_cap": 150,
  "endpoints": ["$ENDPOINT"],
  "issue_tx": "$(tx_of "$ISSUE_OUT")",
  "approved_tx": "$(tx_of "$APPROVE_OUT")",
  "rejected_tx": "$(tx_of "$REJECT_OUT")",
  "network": "stellar:testnet"
}
EOF
cat web/demo.json
