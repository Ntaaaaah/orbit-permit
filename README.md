# Orbit Permit

**A spending permit your AI agent cannot exceed — enforced by a Stellar smart contract.**

AI agents can now pay for APIs on their own (x402 / MPP). What owners cannot do
today is bound that spending: which endpoints, how much per call, how much per
day. Orbit Permit puts those bounds in a Soroban contract on Stellar. Before
the agent pays, it must get the contract's stamp (`authorize`). The contract
records usage and **rejects any payment that would break the permit** — and the
rejection is itself an on-chain transaction the owner can audit.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Testnet only, $0 modal:
XLM from Friendbot, no mainnet, no paid services.

## Live proof (Stellar testnet)

- Contract ID: `CCSYVEFBGY27ZCUMWNMPG2CFVBYGUPRYQ4CQF633VCIUDNYE5DBJSYDV`
- Deploy tx: `df540614aefdfdee91ee59ee8a857ca0bc2d395dd1018c5323003860f276f08d`
- Permit issued tx: `85a86ae2f19a837bf772f1e7002cb32c077269df2d48ba79208a580aa4913d0d`
- Approved spend tx: `50623179f8bc55495a23b1e98428e5adbbcddbfc3808b5d4bdcc80b2dc20e4a9`
- Over-limit attempt tx (rejected on-chain, FAILED): `222e5a2d4ff0fc50eee4d1d3ac14e543e15a62f25ee41fa3c7ed74c0e6e9bf1f`
- Owner: `GCIQLZGZUOZ442RKSIFGR2LG3LTVCRGL4JLEKGBUNYCQAQ3J2DK7SPQY`
- Agent: `GCKMRTWMIJMAMBPZ7NA5UKISZ2XZMQJVZBD73V3NTODOKK7N2OXNHRDU`

Demo flow: per-call cap 100, daily cap 150, one allowed endpoint.
First spend of 100 → **APPROVED**, usage recorded.
Second spend of 100 → would reach 200 > 150 → **OVER LIMIT**, rejected by the
contract with typed error `OverDailyCap`. A spend of 101 is rejected with
`OverPerCallCap`, and a non-allow-listed endpoint with `EndpointNotAllowed`
(all covered by unit tests).

## How it works

1. Owner calls `issue_permit(owner, agent, per_call_cap, daily_cap, endpoints)`.
2. Agent hits a paid API; the API answers HTTP 402 (x402 style).
3. Before paying, the agent calls `authorize(agent, endpoint, amount)`.
   - Within the permit → usage recorded, `SpendApproved` event, agent pays.
   - Outside the permit → typed error, transaction rejected on-chain.
4. Owner can `revoke_permit` at any time; anyone can read `get_permit` /
   `get_usage`.

Payment settlement itself uses x402/MPP as documented in the official Stellar
`agentic-payments` skill (facilitator options include x402.org with no auth;
MPP Charge needs no facilitator). The permit check is facilitator-independent:
it guards the spend before any payment rail moves money, so it works with a
test SEP-41 token when the Circle USDC faucet captcha blocks testnet USDC.

## Run it

Prerequisites: Rust stable + `wasm32v1-none` target, Stellar CLI, Node 18+.

```bash
# 1. Unit tests (approve, over-daily, over-per-call, wrong endpoint)
cd contracts/orbit-permit && cargo test

# 2. Build + deploy to testnet + run the approve vs over-limit demo
cd ../.. && npm install && node scripts/deploy-demo.js
# writes web/demo.json with contract id and tx hashes
# (scripts/demo.sh is the stellar-CLI equivalent)

# 3. Demo paid API + UI
node scripts/paid-api.js          # http://localhost:8402/api/weather?amount=100
python3 -m http.server -d web 8080  # open http://localhost:8080
```

## Layout

- `contracts/orbit-permit/` — Soroban contract (Rust, soroban-sdk) + tests
- `scripts/demo.sh` — keys, Friendbot funding, deploy, permit, demo spends
- `scripts/paid-api.js` — demo paid API (HTTP 402) guarded by the contract
- `web/` — permit-booklet UI (painterly raster art, no vector main art)

## Skills used

Official Stellar skills installed via find-skills (`stellar/stellar-dev-skill`):
`agentic-payments` (x402/MPP design, facilitator choice, testnet setup),
`smart-contracts` (contract anatomy, storage/TTL, typed errors, events,
build/deploy workflow), `dapp` (frontend calling pattern).

## Honest limits

- Testnet demo; amounts are in token smallest units, settlement rail is
  documented but the demo proves the permit guard, not a USDC transfer.
- Daily window is UTC day from ledger timestamp.
- A permit bounds spending; it does not judge whether an API is worth paying.
