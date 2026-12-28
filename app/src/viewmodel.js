// AgentSpend Guard — dashboard view model (pure logic, no DOM, no network).
//
// Turns the policy engine state (src/policy.js, the offline mirror of the
// Soroban contract rules) into everything the demo dashboard renders:
// budget / per-tx cap / spent / remaining / balance / allowlist / expiry,
// plus the scripted demo scenario that follows DEMO-VIDEO-SCRIPT.md
// scene by scene (setup -> approved spend -> three blocked spends ->
// revoke). Keeping this pure makes it unit-testable with `node --test`;
// src/dashboard.js is only the thin DOM layer on top.
//
// Amounts are integer stroops (1 XLM = 10_000_000 stroops). Time is in
// ledger sequence numbers, exactly like the contract.

import { createPolicy, topUp, spend, revoke, state, REASONS } from "./policy.js";

export const XLM = 10_000_000;

// Human-readable labels for every verdict the policy engine can return.
// The dashboard shows these instead of raw reason codes; the code itself
// is still shown in the audit log for verifiability.
export const REASON_LABELS = {
  [REASONS.OK]: "Approved — within policy",
  [REASONS.REVOKED]: "Blocked — guard revoked by owner",
  [REASONS.EXPIRED]: "Blocked — guard expired",
  [REASONS.WRONG_AGENT]: "Blocked — not the designated agent",
  [REASONS.NOT_ALLOWLISTED]: "Blocked — recipient not on allowlist",
  [REASONS.OVER_TX_CAP]: "Blocked — over per-transaction cap",
  [REASONS.OVER_BUDGET]: "Blocked — period budget exhausted",
  [REASONS.BAD_AMOUNT]: "Blocked — invalid amount",
  [REASONS.INSUFFICIENT_FUNDS]: "Blocked — guard balance too low",
};

export function reasonLabel(reason) {
  return REASON_LABELS[reason] ?? `Blocked — ${reason}`;
}

// Format stroops as XLM. By default the amount is exact to the stroop:
// up to 7 decimals (1 XLM = 10_000_000 stroops), trailing zeros trimmed
// but at least 2 decimals kept, so whole demo amounts still read
// "2.00 XLM" / "0.50 XLM" while 1 stroop reads "0.0000001 XLM" instead
// of being rounded away to "0.00 XLM". Passing `decimals` explicitly
// keeps the old fixed-decimal (rounding) display.
export function formatXlm(stroops, decimals) {
  if (!Number.isFinite(stroops)) throw new Error("amount must be a finite number");
  if (decimals !== undefined) {
    return `${(stroops / XLM).toFixed(decimals)} XLM`;
  }
  if (!Number.isInteger(stroops)) {
    // Amounts are integer stroops everywhere in the policy engine; a
    // fractional input is shown rounded to stroop precision (7dp).
    const fixed = (stroops / XLM).toFixed(7);
    const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, ".00");
    const frac = trimmed.split(".")[1] ?? "";
    return `${frac.length >= 2 ? trimmed : `${trimmed}0`} XLM`;
  }
  // Integer arithmetic so the 7-decimal fraction is exact, never a
  // floating-point rounding of stroops / XLM.
  const sign = stroops < 0 ? "-" : "";
  const abs = BigInt(Math.abs(stroops));
  const whole = abs / BigInt(XLM);
  const frac = String(abs % BigInt(XLM))
    .padStart(7, "0")
    .replace(/0+$/, "")
    .padEnd(2, "0");
  return `${sign}${whole}.${frac} XLM`;
}

// Demo scenario, aligned with DEMO-VIDEO-SCRIPT.md:
//   scene 2 setup (budget 10 XLM/period, cap 2 XLM/tx, allowlist, expiry,
//           funded 25 XLM — the owner funds the guard, not the agent)
//   scene 3 approved API purchases
//   scene 4 three blocked spends: over cap, not allowlisted, budget exhausted
//   scene 5 owner revoke -> remaining balance refunded
// Ledger numbers advance ~12 ledgers (~1 minute) per step from a fixed
// start so the demo is deterministic offline. Expiry is far in the future
// relative to the demo ledgers so the countdown stays readable.
export const DEMO_START_LEDGER = 500_000;

export const DEMO_POLICY = {
  owner: "GOWNER_DEMO",
  agent: "GAGENT_DEMO",
  periodBudget: 10 * XLM,
  perTxCap: 2 * XLM,
  periodLedgers: 17_280, // ~1 day at 5s/ledger
  expiryLedger: DEMO_START_LEDGER + 120_960, // ~7 days after demo start
  allowlist: ["GDATA_API", "GCOMPUTE_API"],
  funding: 25 * XLM,
};

// Each step: { scene, title, action } where action is
// { type: "spend", to, amount, memo } or { type: "revoke" }.
// Expected verdicts are asserted in test/dashboard.test.js, not here,
// so this stays a description of the script rather than its own oracle.
export const DEMO_STEPS = [
  { scene: 3, title: "Agent buys a weather data batch", action: { type: "spend", to: "GDATA_API", amount: 1 * XLM, memo: "weather data batch" } },
  { scene: 3, title: "Agent buys an inference job", action: { type: "spend", to: "GCOMPUTE_API", amount: 2 * XLM, memo: "inference job #41" } },
  { scene: 4, title: "Bulk export over the per-tx cap", action: { type: "spend", to: "GDATA_API", amount: 3 * XLM, memo: "bulk export" } },
  { scene: 4, title: "Payment to a shop that is not allowlisted", action: { type: "spend", to: "GUNKNOWN_SHOP", amount: 1 * XLM, memo: "unknown shop" } },
  { scene: 3, title: "Agent buys market data", action: { type: "spend", to: "GDATA_API", amount: 2 * XLM, memo: "market data" } },
  { scene: 3, title: "Agent buys another inference job", action: { type: "spend", to: "GCOMPUTE_API", amount: 2 * XLM, memo: "inference job #42" } },
  { scene: 3, title: "Agent refreshes market data", action: { type: "spend", to: "GDATA_API", amount: 2 * XLM, memo: "market data refresh" } },
  { scene: 3, title: "Last call that fits this period", action: { type: "spend", to: "GDATA_API", amount: 1 * XLM, memo: "final data call" } },
  { scene: 4, title: "One call too many this period", action: { type: "spend", to: "GDATA_API", amount: 1 * XLM, memo: "over period budget" } },
  { scene: 5, title: "Owner revokes — funds return instantly", action: { type: "revoke" } },
];

// A fresh demo session: policy created + funded (scene 2 already applied),
// ledger at the demo start, no steps taken yet.
export function createDemoSession() {
  const policy = createPolicy({
    owner: DEMO_POLICY.owner,
    agent: DEMO_POLICY.agent,
    periodBudget: DEMO_POLICY.periodBudget,
    perTxCap: DEMO_POLICY.perTxCap,
    periodLedgers: DEMO_POLICY.periodLedgers,
    expiryLedger: DEMO_POLICY.expiryLedger,
    allowlist: [...DEMO_POLICY.allowlist],
  });
  topUp(policy, DEMO_POLICY.funding);
  return { policy, ledger: DEMO_START_LEDGER, stepIndex: 0, refunded: null };
}

// Advance the session by one scripted step. Returns a log entry describing
// what happened, or null when the script is finished. The ledger advances
// before each step, mirroring demo.js (~1 minute between purchases).
export function runNextStep(session) {
  const step = DEMO_STEPS[session.stepIndex];
  if (!step) return null;
  session.stepIndex += 1;
  session.ledger += 12;
  if (step.action.type === "revoke") {
    session.refunded = revoke(session.policy);
    return {
      scene: step.scene,
      title: step.title,
      ok: true,
      reason: REASONS.OK,
      label: `Revoked — ${formatXlm(session.refunded)} refunded to owner`,
      to: session.policy.owner,
      amount: session.refunded,
      ledger: session.ledger,
      memo: "revoke",
    };
  }
  const r = spend(session.policy, {
    from: session.policy.agent,
    to: step.action.to,
    amount: step.action.amount,
    ledger: session.ledger,
    memo: step.action.memo,
  });
  return {
    scene: step.scene,
    title: step.title,
    ok: r.ok,
    reason: r.reason,
    label: reasonLabel(r.reason),
    to: r.to,
    amount: r.amount,
    ledger: r.ledger,
    memo: r.memo,
  };
}

export function runAllSteps(session) {
  const entries = [];
  let entry;
  while ((entry = runNextStep(session)) !== null) entries.push(entry);
  return entries;
}

// Everything the dashboard renders for a session, derived in one place so
// the DOM layer never recomputes policy numbers itself.
export function dashboardState(session) {
  const { policy, ledger } = session;
  const s = state(policy, ledger);
  const spentPct =
    policy.periodBudget > 0
      ? Math.min(100, Math.max(0, (s.spentThisPeriod / policy.periodBudget) * 100))
      : 0;
  const status = s.revoked ? "revoked" : s.expired ? "expired" : "active";
  return {
    status,
    owner: policy.owner,
    agent: policy.agent,
    ledger,
    periodBudget: policy.periodBudget,
    perTxCap: policy.perTxCap,
    periodLedgers: policy.periodLedgers,
    spentThisPeriod: s.spentThisPeriod,
    remainingThisPeriod: s.remainingThisPeriod,
    balance: s.balance,
    spentPct,
    allowlist: [...policy.allowlist].sort(),
    expiryLedger: policy.expiryLedger,
    ledgersUntilExpiry: Math.max(0, policy.expiryLedger - ledger),
    refunded: session.refunded,
    stepsDone: session.stepIndex,
    stepsTotal: DEMO_STEPS.length,
    scriptFinished: session.stepIndex >= DEMO_STEPS.length,
  };
}
