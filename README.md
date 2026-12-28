# AgentSpend Guard

On-chain spending policies for AI agents that pay on Stellar.

AI agents can now hold wallets and pay for APIs and services (x402 / MPP style
machine payments). What they should not have is an unlimited wallet.
AgentSpend Guard is a Soroban smart contract that holds an agent's budget and
enforces the owner's rules on every payment:

- **Period budget** — a hard cap per period (e.g. 50 USDC/day; the offline
  demo below uses 10 XLM per ~1-day period), auto-resetting.
- **Per-transaction cap** — no single payment above a set amount.
- **Recipient allowlist** — the agent can only pay approved merchants/services.
- **Expiry** — spends are blocked once the ledger sequence reaches the
  expiry ledger (ledger-based, not wall-clock time).
- **Instant revoke** — the owner can freeze the guard and withdraw remaining
  funds at any moment.

Once deployed, every approved spend settles on Stellar and emits a `spend` event
(recipient, amount, memo, ledger), so the owner can verify what the agent
paid for. (Only approved spends emit events; `init`, `set_allowlist`,
`top_up`, and `revoke` do not.)

## Who it is for

Anyone giving an AI agent money to spend: developers running agents that buy
API calls, data, or compute; teams piloting agent payments who need a safety
rail before mainnet; wallet builders who want delegated, capped spending
without handing over a seed phrase.

## How it works

1. The owner deploys the guard contract and funds it (testnet XLM from
   Friendbot in this demo; USDC would need a trustline and a testnet issuer).
2. The owner sets the policy: agent address, period budget, per-tx cap,
   allowlist, expiry.
3. The agent calls `spend(to, amount, memo)` for each purchase. The contract
   checks the policy on-chain and either settles the payment or rejects it.
4. The owner monitors spend events / `state()` — which returns
   `(balance, spent_this_period, remaining_this_period, revoked)` — tops
   up, updates the allowlist (the only policy field changeable after
   `init`; budget, cap, agent, token, and expiry are fixed), or revokes.

**Units:** every amount passed to the contract (`period_budget`, `per_tx_cap`,
`top_up`/`spend` amounts, and the values `state()` returns) is an integer
count of the token's smallest unit — stroops for XLM (1 XLM = 10,000,000
stroops; Stellar assets use 7 decimals, so 1 USDC = 10,000,000 base units
too). A 50 USDC/day budget is therefore `period_budget = 500_000_000`, not
`50`. The offline demo and dashboard use a 10 XLM period budget, a 2 XLM
per-transaction cap, and 25 XLM of funding.

## How to run

Real testnet demo (live contract, Node 18+):

```bash
cd app
npm install
npm run testnet:check   # REAL TESTNET state() via Soroban RPC, read-only, no secret
AGENT_SECRET=<agent testnet secret> npm run demo:testnet
                        # real 0.1 XLM spend + over-cap spend blocked at simulation
npm run dashboard       # dashboard: REAL TESTNET state panel + OFFLINE SIMULATION below
```

`AGENT_SECRET` is read from the environment only — never commit it
(`.gitignore` excludes `.env` / `*secret*`). The read-only check and the
dashboard's real-state panel need no secret at all.

Offline policy demo (no network, simulation of the same rules):

```bash
cd app
npm test            # 23 unit tests: policy engine + dashboard view model
npm run demo        # OFFLINE SIMULATION: agent buying API calls, guard approving/blocking
```

Contract tests (Rust, offline):

```bash
cd contracts/agent-spend-guard
cargo test          # 18 Soroban contract tests
```

The CLI demo and the dashboard run the same script and end on the same
numbers: 10.00 XLM spent of the 10 XLM period budget, 0.00 XLM remaining,
then instant revoke refunds the remaining 15.00 XLM of the 25 XLM funding to
the owner. Amounts are displayed exact to the stroop (`formatXlm`): whole
amounts read e.g. `10.00 XLM`, while 1 stroop reads `0.0000001 XLM` — never
rounded away to `0.00 XLM`.

The offline part of the dashboard is a static simulation (no keys) driven
by the same policy engine as the CLI demo: it shows period budget, per-tx cap,
spent/remaining, guard balance, recipient allowlist, and expiry, and steps
through the demo script — approved purchases, three blocked spends (over cap,
not allowlisted, budget exhausted), and instant revoke with refund.

Testnet deployment (27 December 2026): the final instance is live on
Stellar testnet at
`CB33TTHHJ6WSJ55RLHZXVMFJB2YHKT6ZGYZ5HO7Q7LJW5EOBUPSXC3DF`
(https://stellar.expert/explorer/testnet/contract/CB33TTHHJ6WSJ55RLHZXVMFJB2YHKT6ZGYZ5HO7Q7LJW5EOBUPSXC3DF),
initialized with `period_budget=100000000` (10 XLM), `per_tx_cap=20000000`
(2 XLM), `period_ledgers=17280`, and funded with 25 testnet XLM. An approved
1 XLM agent spend settled in tx
`99c0b727a6fa1ead81d2552115205f112ac700e31fb7e38ae7fc3755aea15945`; a 3 XLM
spend over the per-tx cap was rejected at simulation. A separate smoke
instance was exercised end to end and revoked before the final instance was
deployed. Demo funds are testnet XLM from Friendbot; no mainnet deployment
is claimed. Full evidence is in `EVIDENCE.md`.

Redeploy it yourself (testnet):

```bash
# prerequisites: Rust + Stellar CLI, a funded testnet identity (Friendbot)
cd contracts/agent-spend-guard
stellar contract build --locked
stellar contract deploy --wasm target/wasm32v1-none/release/agent_spend_guard.wasm \
  --source <your-testnet-identity> --network testnet
# then init IMMEDIATELY in the same session, set_allowlist, and top_up
```

## Repository layout

- `contracts/agent-spend-guard/` — Soroban contract (Rust): policy storage,
  spend enforcement, events, unit tests.
- `app/` — Node demo: real testnet client (`src/testnet.js`,
  `@stellar/stellar-sdk`; `src/testnet-demo.js` runs state → real spend →
  blocked over-cap spend against the deployed contract), policy engine
  mirror (`src/policy.js`, amounts in integer base units — stroops for
  XLM), offline CLI simulation (`src/demo.js`, labelled OFFLINE
  SIMULATION), dashboard (`dashboard.html`, REAL TESTNET state panel via
  `src/serve.js` `/api/testnet-state` + offline simulation below), and
  unit tests.

## Status

Built for Stellar Hacks: Full Orbit (December 2026); submission target
28 December 2026. As of 27 December 2026:

- **Done (offline):** Soroban contract with period budget, per-tx cap,
  allowlist, expiry, and revoke (`cargo test`: 18/18 passing; wasm rebuilt
  16 December 2026 after the contract edge audit: 5,190 bytes optimized,
  sha256 `2b0008388ce0c04eb01854abf3dca5cfde9314b2aa8b449c08ebdf131d00a2bd`);
  policy-engine
  mirror, CLI demo, and dashboard running the same script to the same totals
  (`npm test` in `app/`: 23/23 passing). Amount units are documented
  consistently as integer base units/stroops (see Units above), and displayed
  amounts are exact to the stroop.
- **Done (testnet, 27 December 2026):** final instance deployed and left live (see above and `EVIDENCE.md`); approved 1 XLM spend settled, over-cap spend rejected at simulation.
- **Done (testnet client, 28 December 2026):** `npm run testnet:check`
  reads live `state()`; `npm run demo:testnet` settled a real 0.1 XLM
  agent spend (tx `5ba91283632a626b6c90b62750fed07d19f94986c093960983bbd8fc9cdeca70`)
  and the 3 XLM over-cap spend was blocked at simulation; dashboard shows
  REAL TESTNET state above the OFFLINE SIMULATION. State after that spend:
  balance 23.90 XLM, spent 1.10 XLM, remaining 8.90 XLM, revoked=false.
- **Not done yet:** no mock paid-API endpoint; the offline CLI demo
  (`npm run demo`) remains a local simulation of the same policy rules,
  clearly labelled and separated from the real testnet transactions.

Anything unfinished or mocked is called out here rather than hidden.

## Licence

MIT
