// AgentSpend Guard — demo dashboard (browser DOM layer, no dependencies).
//
// Thin rendering layer over src/viewmodel.js: all numbers and verdicts
// come from the same policy engine the CLI demo and unit tests use, which
// mirrors the Soroban contract rules. This page is fully offline/local —
// mock state only, no network calls, no keys, no wallet. When the testnet
// client lands, it can feed real contract state() into the same view
// model shape.
//
// Serve the app/ folder statically (npm run dashboard) and open
// dashboard.html; ES modules do not load from file:// in most browsers.

import {
  createDemoSession,
  runNextStep,
  dashboardState,
  formatXlm,
  DEMO_STEPS,
} from "./viewmodel.js";

let session = createDemoSession();
const entries = [];

const $ = (id) => document.getElementById(id);

function render() {
  const d = dashboardState(session);
  $("status").textContent = d.status.toUpperCase();
  $("status").dataset.status = d.status;
  $("budget").textContent = formatXlm(d.periodBudget);
  $("cap").textContent = formatXlm(d.perTxCap);
  $("spent").textContent = formatXlm(d.spentThisPeriod);
  $("remaining").textContent = formatXlm(d.remainingThisPeriod);
  $("balance").textContent = formatXlm(d.balance);
  $("ledger").textContent = d.ledger.toLocaleString("en-US");
  $("expiry").textContent =
    `ledger ${d.expiryLedger.toLocaleString("en-US")} ` +
    `(${d.ledgersUntilExpiry.toLocaleString("en-US")} ledgers left)`;
  $("owner").textContent = d.owner;
  $("agent").textContent = d.agent;
  $("allowlist").innerHTML = d.allowlist
    .map((a) => `<li><code>${a}</code></li>`)
    .join("");
  $("spent-bar").style.width = `${d.spentPct}%`;
  $("spent-pct").textContent = `${d.spentPct.toFixed(0)}% of period budget used`;
  $("refund-row").hidden = d.refunded === null;
  if (d.refunded !== null) $("refunded").textContent = formatXlm(d.refunded);

  const next = DEMO_STEPS[d.stepsDone];
  $("next-step").textContent = next
    ? `Next (scene ${next.scene}): ${next.title}`
    : "Demo script finished — reset to run it again.";
  $("btn-next").disabled = d.scriptFinished;
  $("btn-run-all").disabled = d.scriptFinished;

  $("log").innerHTML = entries
    .map(
      (e) => `<tr class="${e.ok ? "ok" : "blocked"}">
        <td>${e.ledger.toLocaleString("en-US")}</td>
        <td>${e.title}</td>
        <td><code>${e.to}</code></td>
        <td class="num">${formatXlm(e.amount)}</td>
        <td>${e.ok ? "APPROVED" : "BLOCKED"}<br><small>${e.label} <code>[${e.reason}]</code></small></td>
      </tr>`,
    )
    .join("");
  $("log-empty").hidden = entries.length > 0;
}

$("btn-next").addEventListener("click", () => {
  const entry = runNextStep(session);
  if (entry) entries.push(entry);
  render();
});

$("btn-run-all").addEventListener("click", () => {
  let entry;
  while ((entry = runNextStep(session)) !== null) entries.push(entry);
  render();
});

$("btn-reset").addEventListener("click", () => {
  session = createDemoSession();
  entries.length = 0;
  render();
});

render();
