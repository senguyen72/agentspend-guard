import { test } from "node:test";
import assert from "node:assert/strict";
import {
  XLM,
  DEMO_POLICY,
  DEMO_STEPS,
  createDemoSession,
  runNextStep,
  runAllSteps,
  dashboardState,
  formatXlm,
  reasonLabel,
} from "../src/viewmodel.js";
import { REASONS } from "../src/policy.js";
import { resolvePath } from "../src/serve.js";

test("fresh demo session shows scene-2 setup: funded, full budget, allowlist, expiry", () => {
  const d = dashboardState(createDemoSession());
  assert.equal(d.status, "active");
  assert.equal(d.periodBudget, 10 * XLM);
  assert.equal(d.perTxCap, 2 * XLM);
  assert.equal(d.spentThisPeriod, 0);
  assert.equal(d.remainingThisPeriod, 10 * XLM);
  assert.equal(d.balance, DEMO_POLICY.funding);
  assert.deepEqual(d.allowlist, ["GCOMPUTE_API", "GDATA_API"]); // sorted for display
  assert.equal(d.ledgersUntilExpiry, d.expiryLedger - d.ledger);
  assert.ok(d.ledgersUntilExpiry > 0);
  assert.equal(d.spentPct, 0);
  assert.equal(d.scriptFinished, false);
});

test("demo script matches video scenes: approvals, 3 blocked reasons in order, revoke last", () => {
  const entries = runAllSteps(createDemoSession());
  assert.equal(entries.length, DEMO_STEPS.length);
  const verdicts = entries.map((e) => e.reason);
  assert.deepEqual(verdicts, [
    REASONS.OK, // weather data batch
    REASONS.OK, // inference job #41
    REASONS.OVER_TX_CAP, // scene 4: bulk export 3 XLM > cap 2
    REASONS.NOT_ALLOWLISTED, // scene 4: unknown shop
    REASONS.OK,
    REASONS.OK,
    REASONS.OK,
    REASONS.OK, // budget exactly exhausted (10/10 XLM)
    REASONS.OVER_BUDGET, // scene 4: one call too many
    REASONS.OK, // scene 5: revoke
  ]);
  // Blocked spends are exactly the three scene-4 steps.
  assert.deepEqual(
    entries.filter((e) => !e.ok).map((e) => e.scene),
    [4, 4, 4],
  );
  assert.equal(entries.at(-1).scene, 5);
});

test("after full script: budget exhausted, balance refunded to owner, guard revoked", () => {
  const session = createDemoSession();
  runAllSteps(session);
  const d = dashboardState(session);
  assert.equal(d.status, "revoked");
  assert.equal(d.spentThisPeriod, 10 * XLM);
  assert.equal(d.remainingThisPeriod, 0);
  assert.equal(d.spentPct, 100);
  assert.equal(d.balance, 0);
  assert.equal(d.refunded, 15 * XLM); // funded 25 - spent 10
  assert.equal(d.scriptFinished, true);
  assert.equal(runNextStep(session), null); // script stays finished
});

test("step-by-step run tracks remaining budget and never lets blocked spends move money", () => {
  const session = createDemoSession();
  runNextStep(session); // -1 XLM approved
  runNextStep(session); // -2 XLM approved
  let d = dashboardState(session);
  assert.equal(d.spentThisPeriod, 3 * XLM);
  assert.equal(d.remainingThisPeriod, 7 * XLM);
  assert.equal(d.balance, 22 * XLM);
  const blocked = runNextStep(session); // over cap
  assert.equal(blocked.ok, false);
  d = dashboardState(session);
  assert.equal(d.spentThisPeriod, 3 * XLM); // unchanged
  assert.equal(d.balance, 22 * XLM); // unchanged
});

test("formatXlm renders exact stroop amounts", () => {
  assert.equal(formatXlm(2 * XLM), "2.00 XLM");
  assert.equal(formatXlm(XLM / 2), "0.50 XLM");
  assert.equal(formatXlm(0), "0.00 XLM");
  assert.throws(() => formatXlm(Number.NaN));
});

test("formatXlm default never rounds sub-0.01 XLM amounts away", () => {
  // 1 stroop and 0.0049 XLM used to render as "0.00 XLM" at fixed 2dp.
  assert.equal(formatXlm(1), "0.0000001 XLM");
  assert.equal(formatXlm(49_000), "0.0049 XLM");
  assert.equal(formatXlm(12_345_678), "1.2345678 XLM");
  assert.equal(formatXlm(1_010_000), "0.101 XLM"); // trailing zeros trimmed
  assert.equal(formatXlm(-1), "-0.0000001 XLM");
  // Explicit decimals keeps the old fixed-decimal rounding display.
  assert.equal(formatXlm(1, 2), "0.00 XLM");
  assert.equal(formatXlm(12_345_678, 2), "1.23 XLM");
});

test("every policy reason has a dashboard label", () => {
  for (const reason of Object.values(REASONS)) {
    const label = reasonLabel(reason);
    assert.ok(label.length > 0, reason);
    assert.ok(!label.includes("undefined"), reason);
  }
  assert.match(reasonLabel(REASONS.OVER_TX_CAP), /per-transaction cap/);
  assert.match(reasonLabel("some_future_reason"), /some_future_reason/);
});

test("static server path resolution stays inside app/ (no traversal)", () => {
  assert.ok(resolvePath("/dashboard.html").endsWith("dashboard.html"));
  assert.ok(resolvePath("/src/viewmodel.js").endsWith("viewmodel.js"));
  const escaped = resolvePath("/../contracts/agent-spend-guard/src/lib.rs");
  assert.ok(escaped === null || !escaped.includes("contracts"));
});

test("static server rejects malformed percent-encoding instead of crashing", () => {
  assert.equal(resolvePath("/%E0%A4%A"), null);
  assert.equal(resolvePath("/%"), null);
});
