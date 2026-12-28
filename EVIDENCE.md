# Testnet evidence — AgentSpend Guard (27–28 December 2026)

Demo funds are testnet XLM from Friendbot; no mainnet deployment is claimed.

- Final contract (live, not revoked): `CB33TTHHJ6WSJ55RLHZXVMFJB2YHKT6ZGYZ5HO7Q7LJW5EOBUPSXC3DF`
  https://stellar.expert/explorer/testnet/contract/CB33TTHHJ6WSJ55RLHZXVMFJB2YHKT6ZGYZ5HO7Q7LJW5EOBUPSXC3DF
- Deploy tx: `83f4af398f3c55c7e6f4855d9e06a3c7550577d3b772fb2a8d014e2c1999f5d6`
- Init tx: `8401cc5182162a5b4475bb3d6e1e6c12a87cc4a1ce9829150499a8a3666b281f`
  (`period_budget=100000000`, `per_tx_cap=20000000`, `period_ledgers=17280`,
  funded with `top_up=250000000` stroops = 25 testnet XLM)
- Approved agent spend of 10000000 stroops (1 XLM, memo "weather data batch"):
  `99c0b727a6fa1ead81d2552115205f112ac700e31fb7e38ae7fc3755aea15945`
  Contract state afterwards: balance 240000000, spent this period 10000000,
  remaining 90000000, revoked=false.
- Blocked spend: an agent spend of 30000000 stroops (3 XLM, over the
  20000000 per-tx cap) to the allowlisted merchant was rejected at simulation
  on the final contract. No tx hash exists for a simulation-rejected call.
- Smoke instance `CDVLYOGC5SZ3F6QJLV4JLCRS6FNK3XUFF2AJ4DU3C4IAZUM6PXNCR5WF`
  was exercised end to end first — approved spends totalling the full 10 XLM
  period budget, blocked over-cap / non-allowlisted / over-budget attempts,
  then owner revoke refunding the remaining 15 XLM
  (revoke tx `4abbb36ac47f10acf0c4c840b37a3f0e825ca2d6681f6925be5de46f740c8cfb`).
  The final instance above was then deployed fresh and left live.

Addresses (public, testnet): owner
`GBVPX5T6ENWPHZ7HBLEHY4TCLGTPEPVWQYF2FV2NN46MK5ORBMRAJOD6`, agent
`GD53OQKENSQJUVYX4ZCSYIXJAGBHXJBUTOJPF2EKORH327WBS2PPTKLR`, merchant
`GCWGDKLSD4FSMRXHHMIEQQ4MLUSJRPQSDJBRQRZICHHU26MT5TPGQC6V`, token (XLM SAC)
`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.

Tests re-run 27 December 2026: `cargo test` 18/18 PASS, `npm test` 23/23 PASS.
Wasm: `agent_spend_guard.wasm`, 5,190 bytes, sha256
`2b0008388ce0c04eb01854abf3dca5cfde9314b2aa8b449c08ebdf131d00a2bd`.

## Testnet client run (28 December 2026)

`app/src/testnet.js` (`@stellar/stellar-sdk`) against the final contract:

- `npm run testnet:check` — live `state()`: balance 24.00 XLM, spent
  1.00 XLM, remaining 9.00 XLM, revoked=false (matches 27 Dec evidence).
- `npm run demo:testnet` — real agent spend of 1000000 stroops (0.1 XLM,
  memo "testnet demo api call") settled:
  `5ba91283632a626b6c90b62750fed07d19f94986c093960983bbd8fc9cdeca70`
  (Horizon testnet: successful, ledger 6479282). State after: balance
  23.90 XLM, spent 1.10 XLM, remaining 8.90 XLM, revoked=false.
- Over-cap spend of 30000000 stroops (3 XLM > 2 XLM cap) blocked at
  simulation: `HostError: Error(WasmVm, InvalidAction)` (wasm strips
  panic strings; no tx submitted).
- Dashboard `/api/testnet-state` serves the same live state() labelled
  REAL TESTNET; the scripted demo below it is labelled OFFLINE SIMULATION.
