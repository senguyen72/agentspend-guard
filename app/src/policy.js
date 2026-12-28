// AgentSpend Guard — policy engine (pure logic, no dependencies).
//
// This mirrors the rules enforced on-chain by the Soroban contract in
// contracts/agent-spend-guard. Keeping the logic pure makes it unit-testable
// offline and lets the CLI demo explain *why* a spend was blocked before
// ever submitting a transaction.
//
// Amounts are integer base units of the token — stroops when the token
// is XLM (1 XLM = 10_000_000 stroops; Stellar assets use 7 decimals, so
// 1 USDC = 10_000_000 base units). Time is measured in ledger sequence
// numbers, matching how the contract sees time.

export const REASONS = {
  OK: "ok",
  REVOKED: "guard_revoked",
  EXPIRED: "guard_expired",
  WRONG_AGENT: "wrong_agent",
  NOT_ALLOWLISTED: "recipient_not_allowlisted",
  OVER_TX_CAP: "over_per_tx_cap",
  OVER_BUDGET: "over_period_budget",
  BAD_AMOUNT: "bad_amount",
  INSUFFICIENT_FUNDS: "insufficient_funds",
};

export function createPolicy({
  owner,
  agent,
  periodBudget,
  perTxCap,
  periodLedgers,
  expiryLedger,
  allowlist = [],
}) {
  if (!owner || !agent) throw new Error("owner and agent are required");
  // Safe integers only: past 2^53 a Number amount silently rounds, which
  // would misstate the budget. The contract uses i128; this mirror
  // rejects what it cannot represent exactly instead of approximating.
  if (
    !Number.isSafeInteger(periodBudget) ||
    !Number.isSafeInteger(perTxCap) ||
    periodBudget <= 0 ||
    perTxCap <= 0
  )
    throw new Error("budgets must be positive integer base units");
  if (perTxCap > periodBudget) throw new Error("per-tx cap cannot exceed period budget");
  if (!Number.isSafeInteger(periodLedgers) || periodLedgers <= 0)
    throw new Error("periodLedgers must be a positive integer");
  // A NaN/undefined expiry would compare false forever ("never
  // expires"); the contract init rejects a non-future expiry outright.
  if (!Number.isSafeInteger(expiryLedger) || expiryLedger <= 0)
    throw new Error("expiryLedger must be a positive integer");
  return {
    owner,
    agent,
    periodBudget,
    perTxCap,
    periodLedgers,
    expiryLedger,
    allowlist: new Set(allowlist),
    balance: 0,
    spentThisPeriod: 0,
    periodStartLedger: null, // set on first spend
    revoked: false,
    log: [],
  };
}

export function topUp(policy, amount) {
  if (
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(policy.balance + amount)
  )
    throw new Error("top-up amount must be positive integer base units");
  policy.balance += amount;
  return policy.balance;
}

// Ledger sequence is caller-supplied chain state, not agent input: a
// non-integer ledger (NaN/undefined/fraction) is a programmer error, so
// it throws instead of returning a verdict. NaN comparisons are all
// false, which would otherwise approve spends blind and poison
// periodStartLedger for every later call.
function requireLedger(ledger) {
  if (!Number.isSafeInteger(ledger) || ledger < 0)
    throw new Error("ledger must be a non-negative integer");
}

export function revoke(policy) {
  policy.revoked = true;
  const refund = policy.balance;
  policy.balance = 0;
  return refund;
}

function rollPeriod(policy, ledger) {
  if (policy.periodStartLedger === null) {
    policy.periodStartLedger = ledger;
    return;
  }
  const elapsed = ledger - policy.periodStartLedger;
  if (elapsed >= policy.periodLedgers) {
    const periods = Math.floor(elapsed / policy.periodLedgers);
    policy.periodStartLedger += periods * policy.periodLedgers;
    policy.spentThisPeriod = 0;
  }
}

// Evaluate a spend without mutating state. Returns { ok, reason }.
export function checkSpend(policy, { from, to, amount, ledger }) {
  requireLedger(ledger);
  if (policy.revoked) return { ok: false, reason: REASONS.REVOKED };
  if (ledger >= policy.expiryLedger) return { ok: false, reason: REASONS.EXPIRED };
  if (from !== policy.agent) return { ok: false, reason: REASONS.WRONG_AGENT };
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: REASONS.BAD_AMOUNT };
  if (!policy.allowlist.has(to)) return { ok: false, reason: REASONS.NOT_ALLOWLISTED };
  if (amount > policy.perTxCap) return { ok: false, reason: REASONS.OVER_TX_CAP };
  // Budget check needs the period rolled to `ledger`; compute without mutating.
  let spent = policy.spentThisPeriod;
  if (
    policy.periodStartLedger !== null &&
    ledger - policy.periodStartLedger >= policy.periodLedgers
  ) {
    spent = 0;
  }
  // amount > budget - spent, not spent + amount > budget: the sum can
  // leave safe-integer range near 2^53 and round the comparison.
  if (amount > policy.periodBudget - spent) return { ok: false, reason: REASONS.OVER_BUDGET };
  if (amount > policy.balance) return { ok: false, reason: REASONS.INSUFFICIENT_FUNDS };
  return { ok: true, reason: REASONS.OK };
}

// Apply a spend: checks first, mutates only on success, always logs.
export function spend(policy, { from, to, amount, ledger, memo = "" }) {
  const verdict = checkSpend(policy, { from, to, amount, ledger });
  const entry = { from, to, amount, ledger, memo, ...verdict };
  policy.log.push(entry);
  if (!verdict.ok) return entry;
  rollPeriod(policy, ledger);
  policy.balance -= amount;
  policy.spentThisPeriod += amount;
  return entry;
}

export function state(policy, ledger) {
  requireLedger(ledger);
  let spent = policy.spentThisPeriod;
  if (
    policy.periodStartLedger !== null &&
    ledger - policy.periodStartLedger >= policy.periodLedgers
  ) {
    spent = 0;
  }
  return {
    balance: policy.balance,
    spentThisPeriod: spent,
    remainingThisPeriod: policy.periodBudget - spent,
    revoked: policy.revoked,
    expired: ledger >= policy.expiryLedger,
  };
}
