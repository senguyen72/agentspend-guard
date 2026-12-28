import { test } from "node:test";
import assert from "node:assert/strict";
import { createPolicy, topUp, revoke, spend, checkSpend, state, REASONS } from "../src/policy.js";

const XLM = 10_000_000;
const OWNER = "GOWNER";
const AGENT = "GAGENT";
const API = "GAPI_MERCHANT";
const OTHER = "GSTRANGER";

function freshPolicy() {
  const p = createPolicy({
    owner: OWNER,
    agent: AGENT,
    periodBudget: 50 * XLM,
    perTxCap: 5 * XLM,
    periodLedgers: 17280, // ~1 day at 5s/ledger
    expiryLedger: 1_000_000,
    allowlist: [API],
  });
  topUp(p, 100 * XLM);
  return p;
}

test("approves a normal allowlisted spend and debits balance + budget", () => {
  const p = freshPolicy();
  const r = spend(p, { from: AGENT, to: API, amount: 2 * XLM, ledger: 100, memo: "api-call" });
  assert.equal(r.ok, true);
  assert.equal(state(p, 100).balance, 98 * XLM);
  assert.equal(state(p, 100).remainingThisPeriod, 48 * XLM);
});

test("blocks recipients outside the allowlist", () => {
  const p = freshPolicy();
  const r = spend(p, { from: AGENT, to: OTHER, amount: 1 * XLM, ledger: 100 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, REASONS.NOT_ALLOWLISTED);
  assert.equal(state(p, 100).balance, 100 * XLM);
});

test("blocks spends over the per-transaction cap", () => {
  const p = freshPolicy();
  const r = spend(p, { from: AGENT, to: API, amount: 6 * XLM, ledger: 100 });
  assert.equal(r.reason, REASONS.OVER_TX_CAP);
});

test("blocks spends that would exceed the period budget", () => {
  const p = freshPolicy();
  for (let i = 0; i < 10; i++) {
    assert.equal(spend(p, { from: AGENT, to: API, amount: 5 * XLM, ledger: 100 + i }).ok, true);
  }
  const r = spend(p, { from: AGENT, to: API, amount: 1, ledger: 200 });
  assert.equal(r.reason, REASONS.OVER_BUDGET);
});

test("period budget resets after periodLedgers", () => {
  const p = freshPolicy();
  spend(p, { from: AGENT, to: API, amount: 5 * XLM, ledger: 100 });
  const later = 100 + 17280;
  assert.equal(state(p, later).remainingThisPeriod, 50 * XLM);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 5 * XLM, ledger: later }).ok, true);
});

test("only the designated agent can spend", () => {
  const p = freshPolicy();
  const r = spend(p, { from: OTHER, to: API, amount: 1 * XLM, ledger: 100 });
  assert.equal(r.reason, REASONS.WRONG_AGENT);
});

test("expired guard blocks everything", () => {
  const p = freshPolicy();
  const r = spend(p, { from: AGENT, to: API, amount: 1 * XLM, ledger: 1_000_000 });
  assert.equal(r.reason, REASONS.EXPIRED);
});

test("revoke freezes the guard and refunds the balance", () => {
  const p = freshPolicy();
  spend(p, { from: AGENT, to: API, amount: 2 * XLM, ledger: 100 });
  assert.equal(revoke(p), 98 * XLM);
  const r = spend(p, { from: AGENT, to: API, amount: 1 * XLM, ledger: 101 });
  assert.equal(r.reason, REASONS.REVOKED);
});

test("checkSpend does not mutate state", () => {
  const p = freshPolicy();
  const v = checkSpend(p, { from: AGENT, to: API, amount: 5 * XLM, ledger: 100 });
  assert.equal(v.ok, true);
  assert.equal(state(p, 100).balance, 100 * XLM);
  assert.equal(p.log.length, 0);
});

test("rejects non-positive and fractional amounts", () => {
  const p = freshPolicy();
  assert.equal(spend(p, { from: AGENT, to: API, amount: 0, ledger: 100 }).reason, REASONS.BAD_AMOUNT);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 1.5, ledger: 100 }).reason, REASONS.BAD_AMOUNT);
});

test("rejects fractional base units in createPolicy budgets and topUp", () => {
  const base = {
    owner: OWNER,
    agent: AGENT,
    periodBudget: 50 * XLM,
    perTxCap: 5 * XLM,
    periodLedgers: 17280,
    expiryLedger: 1_000_000,
    allowlist: [API],
  };
  assert.throws(() => createPolicy({ ...base, periodBudget: 1.5 }), /positive integer base units/);
  assert.throws(() => createPolicy({ ...base, perTxCap: 0.5 }), /positive integer base units/);
  const p = createPolicy(base);
  assert.throws(() => topUp(p, 1.5), /positive integer base units/);
  assert.equal(state(p, 100).balance, 0); // rejected top-up did not credit
  // Valid integer base units (including a single base unit) still pass.
  assert.equal(topUp(p, 1), 1);
  assert.equal(topUp(p, 100 * XLM), 100 * XLM + 1);
});

test("createPolicy rejects non-integer period/expiry and unsafe-integer budgets", () => {
  const base = {
    owner: OWNER,
    agent: AGENT,
    periodBudget: 50 * XLM,
    perTxCap: 5 * XLM,
    periodLedgers: 17280,
    expiryLedger: 1_000_000,
    allowlist: [API],
  };
  // A NaN/undefined expiry must never silently mean "never expires"
  // (the contract init rejects expiry <= current ledger outright).
  for (const expiryLedger of [Number.NaN, undefined, 0, -1, 1.5]) {
    assert.throws(() => createPolicy({ ...base, expiryLedger }), /expiryLedger/);
  }
  for (const periodLedgers of [Number.NaN, undefined, 0, -10, 1.5]) {
    assert.throws(() => createPolicy({ ...base, periodLedgers }), /periodLedgers/);
  }
  assert.throws(() => createPolicy({ ...base, periodBudget: 2 ** 53 }), /positive integer/);
  assert.throws(() => createPolicy({ ...base, perTxCap: 2 ** 53 }), /positive integer/);
});

test("spend/state reject a non-integer ledger instead of approving blind", () => {
  const p = freshPolicy();
  for (const ledger of [Number.NaN, undefined, -1, 1.5]) {
    assert.throws(
      () => spend(p, { from: AGENT, to: API, amount: 1 * XLM, ledger }),
      /ledger/,
    );
    assert.throws(() => state(p, ledger), /ledger/);
  }
  // Nothing moved and no verdict was logged for the invalid calls.
  assert.equal(p.balance, 100 * XLM);
  assert.equal(p.log.length, 0);
  // Unsafe-integer amounts are bad amounts, not silently rounded spends.
  assert.equal(
    spend(p, { from: AGENT, to: API, amount: 2 ** 53, ledger: 100 }).reason,
    REASONS.BAD_AMOUNT,
  );
});

test("exact cap/budget/expiry boundaries, multi-period phase, late top-up recovery", () => {
  const p = createPolicy({
    owner: OWNER,
    agent: AGENT,
    periodBudget: 100,
    perTxCap: 40,
    periodLedgers: 10,
    expiryLedger: 1000,
    allowlist: [API],
  });
  topUp(p, 500);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 40, ledger: 100 }).ok, true);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 40, ledger: 100 }).ok, true);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 20, ledger: 100 }).ok, true);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 1, ledger: 100 }).reason, REASONS.OVER_BUDGET);
  // Multi-period skip keeps phase anchored at first spend (100): reset at
  // 130/140, not 135/145.
  assert.equal(state(p, 135).spentThisPeriod, 0);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 40, ledger: 135 }).ok, true);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 40, ledger: 139 }).ok, true);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 40, ledger: 139 }).reason, REASONS.OVER_BUDGET);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 40, ledger: 140 }).ok, true);
  // Last live ledger is expiry - 1.
  assert.equal(spend(p, { from: AGENT, to: API, amount: 1, ledger: 999 }).ok, true);
  assert.equal(spend(p, { from: AGENT, to: API, amount: 1, ledger: 1000 }).reason, REASONS.EXPIRED);
  // Insufficient funds is its own reason and moves nothing.
  const q = createPolicy({
    owner: OWNER, agent: AGENT, periodBudget: 100, perTxCap: 40,
    periodLedgers: 10, expiryLedger: 1000, allowlist: [API],
  });
  topUp(q, 30);
  assert.equal(spend(q, { from: AGENT, to: API, amount: 40, ledger: 100 }).reason, REASONS.INSUFFICIENT_FUNDS);
  assert.equal(state(q, 100).balance, 30);
  // Top-up after revoke is recoverable by revoking again (mirrors contract).
  assert.equal(revoke(q), 30);
  topUp(q, 50);
  assert.equal(spend(q, { from: AGENT, to: API, amount: 1, ledger: 101 }).reason, REASONS.REVOKED);
  assert.equal(revoke(q), 50);
  // Cumulative top-ups cannot overflow past safe-integer precision.
  assert.throws(() => topUp(q, 2 ** 53), /positive integer/);
});
