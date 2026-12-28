// Real Stellar testnet client for the deployed AgentSpend Guard contract.
//
// Read path (state) needs no secret. The spend path signs with the agent
// secret taken ONLY from the AGENT_SECRET environment variable — never
// commit a secret; .gitignore already excludes .env / *secret* files.
// Demo funds are testnet XLM from Friendbot; no mainnet claim.

import {
  Address,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

export const TESTNET = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  contractId:
    process.env.CONTRACT_ID ??
    "CB33TTHHJ6WSJ55RLHZXVMFJB2YHKT6ZGYZ5HO7Q7LJW5EOBUPSXC3DF",
  agentPublic:
    process.env.AGENT_PUBLIC ??
    "GD53OQKENSQJUVYX4ZCSYIXJAGBHXJBUTOJPF2EKORH327WBS2PPTKLR",
  merchantPublic:
    process.env.MERCHANT_PUBLIC ??
    "GCWGDKLSD4FSMRXHHMIEQQ4MLUSJRPQSDJBRQRZICHHU26MT5TPGQC6V",
  explorerTx: (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
  explorerContract: (id) =>
    `https://stellar.expert/explorer/testnet/contract/${id}`,
};

export function makeServer() {
  return new rpc.Server(TESTNET.rpcUrl);
}

async function buildCall(server, sourcePublic, method, args = []) {
  const account = await server.getAccount(sourcePublic);
  const contract = new Contract(TESTNET.contractId);
  return new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();
}

// state() -> { balance, spentThisPeriod, remainingThisPeriod, revoked }
// Amounts are stroops (BigInt). Read-only: simulated, never submitted.
export async function readState(server = makeServer()) {
  const tx = await buildCall(server, TESTNET.agentPublic, "state");
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`state() simulation failed: ${sim.error}`);
  }
  const [balance, spent, remaining, revoked] = scValToNative(
    sim.result.retval,
  );
  return {
    balance,
    spentThisPeriod: spent,
    remainingThisPeriod: remaining,
    revoked,
    latestLedger: sim.latestLedger,
  };
}

function spendArgs(to, amountStroops, memo) {
  return [
    new Address(to).toScVal(),
    nativeToScVal(BigInt(amountStroops), { type: "i128" }),
    nativeToScVal(memo, { type: "string" }),
  ];
}

// Simulate a spend without submitting. Returns { ok, error? }.
export async function simulateSpend({ to, amountStroops, memo }) {
  const server = makeServer();
  const tx = await buildCall(
    server,
    TESTNET.agentPublic,
    "spend",
    spendArgs(to, amountStroops, memo),
  );
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { ok: false, error: sim.error };
  return { ok: true };
}

// Real spend: simulate, prepare, sign with AGENT_SECRET, submit, poll.
// Returns { ok:true, hash } or { ok:false, error } when the contract
// blocks it at simulation (no tx is submitted in that case).
export async function spend({ to, amountStroops, memo }) {
  const secret = process.env.AGENT_SECRET;
  if (!secret) {
    throw new Error(
      "AGENT_SECRET env var is required for a real spend (never commit it)",
    );
  }
  const keypair = Keypair.fromSecret(secret);
  if (keypair.publicKey() !== TESTNET.agentPublic) {
    throw new Error("AGENT_SECRET does not match AGENT_PUBLIC");
  }
  const server = makeServer();
  const tx = await buildCall(
    server,
    TESTNET.agentPublic,
    "spend",
    spendArgs(to, amountStroops, memo),
  );
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { ok: false, error: sim.error };

  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    return { ok: false, error: JSON.stringify(sent.errorResult ?? sent) };
  }
  for (let i = 0; i < 30; i++) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") return { ok: true, hash: sent.hash };
    if (got.status === "FAILED") {
      return { ok: false, hash: sent.hash, error: "transaction FAILED" };
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { ok: false, hash: sent.hash, error: "timed out waiting for result" };
}
