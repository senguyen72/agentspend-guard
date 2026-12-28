// Minimal static file server for the offline demo dashboard.
// No dependencies: serves this app/ folder on localhost so the ES modules
// in dashboard.html load (file:// blocks module imports in most browsers).
// Usage: npm run dashboard   ->  http://localhost:4173/dashboard.html

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = Number(process.env.PORT ?? 4173);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

// Resolve a request path inside ROOT, or return null if it escapes ROOT
// (path traversal) — exported for unit tests.
export function resolvePath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null; // malformed percent-encoding: 403, not a crashed server
  }
  const clean = normalize(decoded.replace(/^\/+/, ""));
  if (clean === ".." || clean.startsWith("../") || clean.startsWith("..\\")) return null;
  const full = join(ROOT, clean === "." ? "dashboard.html" : clean);
  return full.startsWith(ROOT) ? full : null;
}

export function createDashboardServer() {
  return createServer(async (req, res) => {
    const urlPath = new URL(req.url, "http://localhost").pathname;
    if (urlPath === "/api/testnet-state") {
      // REAL TESTNET state() via Soroban RPC (read-only, no secret).
      try {
        const { readState, TESTNET } = await import("./testnet.js");
        const s = await readState();
        const body = JSON.stringify({
          source: "REAL TESTNET",
          contractId: TESTNET.contractId,
          balanceStroops: String(s.balance),
          spentThisPeriodStroops: String(s.spentThisPeriod),
          remainingThisPeriodStroops: String(s.remainingThisPeriod),
          revoked: s.revoked,
          latestLedger: s.latestLedger,
        });
        res.writeHead(200, { "content-type": "application/json" }).end(body);
      } catch (e) {
        res.writeHead(502, { "content-type": "application/json" })
          .end(JSON.stringify({ source: "REAL TESTNET", error: String(e) }));
      }
      return;
    }
    const file = resolvePath(urlPath === "/" ? "/dashboard.html" : urlPath);
    if (!file) {
      res.writeHead(403).end("forbidden");
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createDashboardServer().listen(PORT, () => {
    console.log(`AgentSpend Guard dashboard: http://localhost:${PORT}/dashboard.html`);
  });
}
