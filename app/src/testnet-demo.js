// REAL TESTNET demo: drives the deployed AgentSpend Guard contract.
//
//   npm run testnet:check   read-only state() from Soroban RPC (no secret)
//   npm run demo:testnet    state -> real 0.1 XLM spend (needs AGENT_SECRET)
//                           -> state -> over-cap spend blocked at simulation
//
// Every number printed here comes from the live testnet contract, unlike
// `npm run demo`, which is an offline simulation. Testnet XLM only.

import { TESTNET, readState, simulateSpend, spend } from "./testnet.js";
import { formatXlm } from "./viewmodel.js";

const fmt = (stroops) => formatXlm(Number(stroops));

function printState(label, s) {
  console.log(
    `${label} balance ${fmt(s.balance)}, spent this period ` +
      `${fmt(s.spentThisPeriod)}, remaining ${fmt(s.remainingThisPeriod)}, ` +
      `revoked=${s.revoked} (ledger ${s.latestLedger})`,
  );
}

console.log("AgentSpend Guard — REAL TESTNET");
console.log(`Contract ${TESTNET.contractId}`);
console.log(TESTNET.explorerContract(TESTNET.contractId));

const before = await readState();
printState("state() before:", before);

if (process.argv.includes("--check")) {
  console.log("Read-only check OK (no transaction submitted).");
  process.exit(0);
}

const small = await spend({
  to: TESTNET.merchantPublic,
  amountStroops: 1_000_000, // 0.1 XLM, under the 2 XLM per-tx cap
  memo: "testnet demo api call",
});
if (!small.ok) {
  console.error(`APPROVED spend unexpectedly failed: ${small.error}`);
  process.exit(1);
}
console.log(`APPROVED  0.10 XLM -> merchant, tx ${small.hash}`);
console.log(TESTNET.explorerTx(small.hash));

printState("state() after: ", await readState());

const overCap = await simulateSpend({
  to: TESTNET.merchantPublic,
  amountStroops: 30_000_000, // 3 XLM > 2 XLM per-tx cap
  memo: "over cap demo",
});
if (overCap.ok) {
  console.error("BLOCKED spend unexpectedly passed simulation");
  process.exit(1);
}
console.log(`BLOCKED   3.00 XLM -> merchant (over per-tx cap, simulation)`);
console.log(`  contract error: ${overCap.error}`);
