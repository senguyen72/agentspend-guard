// Offline demo: an AI agent buys API calls through AgentSpend Guard.
// No network, no keys — this exercises the same policy rules the Soroban
// contract enforces on-chain. The testnet client (real contract calls)
// is added during the hackathon window.

import { createPolicy, topUp, spend, revoke, state } from "./policy.js";
import { formatXlm, XLM } from "./viewmodel.js";

// Exact-to-the-stroop display (see formatXlm): sub-0.01 XLM amounts are
// never rounded away to "0.00 XLM"; whole amounts still read "2.00 XLM".
const fmt = formatXlm;

const policy = createPolicy({
  owner: "GOWNER_DEMO",
  agent: "GAGENT_DEMO",
  periodBudget: 10 * XLM, // 10 XLM per period
  perTxCap: 2 * XLM, // max 2 XLM per purchase
  periodLedgers: 17280,
  expiryLedger: 620_960, // demo start 500_000 + 120_960 (~7 days), as in viewmodel.js DEMO_POLICY
  allowlist: ["GDATA_API", "GCOMPUTE_API"],
});
topUp(policy, 25 * XLM);

// Same scenario as the dashboard (viewmodel.js DEMO_STEPS) and the demo
// video, so all three end on one set of numbers: spent 10.00 XLM,
// remaining 0.00 XLM, then owner revoke refunds 15.00 XLM.
const purchases = [
  { to: "GDATA_API", amount: 1 * XLM, memo: "weather data batch" },
  { to: "GCOMPUTE_API", amount: 2 * XLM, memo: "inference job #41" },
  { to: "GDATA_API", amount: 3 * XLM, memo: "bulk export" },
  { to: "GUNKNOWN_SHOP", amount: 1 * XLM, memo: "unknown shop" },
  { to: "GDATA_API", amount: 2 * XLM, memo: "market data" },
  { to: "GCOMPUTE_API", amount: 2 * XLM, memo: "inference job #42" },
  { to: "GDATA_API", amount: 2 * XLM, memo: "market data refresh" },
  { to: "GDATA_API", amount: 1 * XLM, memo: "final data call" },
  { to: "GDATA_API", amount: 1 * XLM, memo: "over period budget" },
];

console.log("AgentSpend Guard — offline demo");
console.log(`Budget ${fmt(policy.periodBudget)}/period, per-tx cap ${fmt(policy.perTxCap)}, funded ${fmt(25 * XLM)}\n`);

let ledger = 500_000;
for (const buy of purchases) {
  ledger += 12; // ~1 minute of ledgers between purchases
  const r = spend(policy, { from: policy.agent, ledger, ...buy });
  const mark = r.ok ? "APPROVED" : "BLOCKED ";
  console.log(`${mark}  ${fmt(buy.amount).padStart(9)} -> ${buy.to.padEnd(14)} ${buy.memo}${r.ok ? "" : `  [${r.reason}]`}`);
}

const s = state(policy, ledger);
console.log(`\nBalance left ${fmt(s.balance)}, spent this period ${fmt(s.spentThisPeriod)}, remaining budget ${fmt(s.remainingThisPeriod)}`);

ledger += 12;
const refunded = revoke(policy);
console.log(`REVOKED   owner revokes the guard -> ${fmt(refunded)} refunded to owner`);
const after = state(policy, ledger);
console.log(`Balance left ${fmt(after.balance)}, spent this period ${fmt(after.spentThisPeriod)}, remaining budget ${fmt(after.remainingThisPeriod)}`);
