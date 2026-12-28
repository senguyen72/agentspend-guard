//! Soroban testutils tests for the T1–T14 matrix in BUILD-START-15DEC.md §2,
//! plus t15 (init without owner auth, init-auth fix) and t16–t18
//! (ledger-0 period anchor, i128 overflow, uninitialized calls, exact
//! boundaries; edge audit 16/12, CONTRACT-EDGE-AUDIT-2026-12-16.md).
//! Written 15/12/2026 (inside the scoring window). All local, no network.
//!
//! Units: every amount below (budget 100, cap 40, fund 500, mint 10_000,
//! spends 30/40/41, balances and `state()` values) is a raw count of the
//! SAC test token's smallest unit — base units, i.e. stroops if the token
//! were XLM (1 XLM = 10_000_000 stroops; Stellar assets use 7 decimals, so
//! 1 USDC = 10_000_000 base units — see the module docs in lib.rs). They
//! are NOT whole XLM: e.g. budget 100 = 100 stroops = 0.0000100 XLM. The
//! small numbers are chosen for readable boundary arithmetic only. Likewise
//! the 10-ledger test period is shortened for tests; a ~1-day period at
//! 5s/ledger would be 17_280 ledgers (as in the demo), not 10.

extern crate std;

use crate::{AgentSpendGuard, AgentSpendGuardClient};
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token, vec, Address, Env, IntoVal, String, Vec,
};

struct Fixture {
    env: Env,
    owner: Address,
    agent: Address,
    recipient: Address,
    other: Address,
    token_id: Address,
    contract_id: Address,
}

impl Fixture {
    fn client(&self) -> AgentSpendGuardClient<'_> {
        AgentSpendGuardClient::new(&self.env, &self.contract_id)
    }
    fn token(&self) -> token::Client<'_> {
        token::Client::new(&self.env, &self.token_id)
    }
    fn memo(&self) -> String {
        String::from_str(&self.env, "test")
    }
}

/// Fresh env at ledger 100, guard initialized (budget 100, cap 40 — token
/// base units/stroops, not whole XLM; period 10 ledgers, shortened for
/// tests vs 17_280 ≈ 1 day; expiry 1000), recipient allowlisted, funded
/// `fund` (also base units).
fn setup(fund: i128) -> Fixture {
    setup_params(100, 40, 10, 1000, fund)
}

fn setup_params(
    period_budget: i128,
    per_tx_cap: i128,
    period_ledgers: u32,
    expiry_ledger: u32,
    fund: i128,
) -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let recipient = Address::generate(&env);
    let other = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env
        .register_stellar_asset_contract_v2(token_admin.clone())
        .address();
    token::StellarAssetClient::new(&env, &token_id).mint(&owner, &10_000);
    let contract_id = env.register(AgentSpendGuard, ());
    let f = Fixture {
        env,
        owner,
        agent,
        recipient,
        other,
        token_id,
        contract_id,
    };
    f.client().init(
        &f.owner,
        &f.agent,
        &f.token_id,
        &period_budget,
        &per_tx_cap,
        &period_ledgers,
        &expiry_ledger,
    );
    let mut allowlist: Vec<Address> = Vec::new(&f.env);
    allowlist.push_back(f.recipient.clone());
    f.client().set_allowlist(&allowlist);
    if fund > 0 {
        f.client().top_up(&f.owner, &fund);
    }
    f
}

#[test]
fn t1_init_twice_panics() {
    let f = setup(0);
    let res = f.client().try_init(
        &f.owner,
        &f.agent,
        &f.token_id,
        &100,
        &40,
        &10,
        &1000,
    );
    assert!(res.is_err());
}

#[test]
fn t2_init_bad_params_panic() {
    // per_tx_cap > period_budget
    assert!(std::panic::catch_unwind(|| setup_params(100, 101, 10, 1000, 0)).is_err());
    // non-positive budget / cap
    assert!(std::panic::catch_unwind(|| setup_params(0, 40, 10, 1000, 0)).is_err());
    assert!(std::panic::catch_unwind(|| setup_params(100, 0, 10, 1000, 0)).is_err());
    // period_ledgers = 0 (would divide by zero in spend)
    assert!(std::panic::catch_unwind(|| setup_params(100, 40, 0, 1000, 0)).is_err());
    // expiry <= current ledger (100)
    assert!(std::panic::catch_unwind(|| setup_params(100, 40, 10, 100, 0)).is_err());
    assert!(std::panic::catch_unwind(|| setup_params(100, 40, 10, 99, 0)).is_err());
}

#[test]
fn t3_valid_spend_transfers_and_emits() {
    let f = setup(500);
    f.client().spend(&f.recipient, &30, &f.memo());
    // events().all() only holds the last invocation's events, so read them
    // before any further contract call.
    let events = f.env.events().all();
    assert!(!events.is_empty());
    let rendered = std::format!("{:?}", events);
    assert!(rendered.contains("spend"), "events: {rendered}");
    assert_eq!(f.token().balance(&f.recipient), 30);
    assert_eq!(f.token().balance(&f.contract_id), 470);
    assert_eq!(f.client().state(), (470, 30, 70, false));
}

#[test]
fn t4_spend_without_agent_auth_fails() {
    let f = setup(500);
    // Only a non-agent address authorizes this spend invocation; the
    // contract requires the designated agent's auth, so it must fail.
    let memo = f.memo();
    let res = f
        .client()
        .mock_auths(&[MockAuth {
            address: &f.other,
            invoke: &MockAuthInvoke {
                contract: &f.contract_id,
                fn_name: "spend",
                args: (f.recipient.clone(), 10i128, memo.clone()).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .try_spend(&f.recipient, &10, &memo);
    assert!(res.is_err());
    assert_eq!(f.token().balance(&f.recipient), 0);
}

#[test]
fn t5_recipient_not_allowlisted_panics() {
    let f = setup(500);
    let res = f.client().try_spend(&f.other, &10, &f.memo());
    assert!(res.is_err());
    assert_eq!(f.token().balance(&f.other), 0);
    assert_eq!(f.client().state(), (500, 0, 100, false));
}

#[test]
fn t6_over_per_tx_cap_panics() {
    let f = setup(500);
    assert!(f.client().try_spend(&f.recipient, &41, &f.memo()).is_err());
    assert_eq!(f.token().balance(&f.recipient), 0);
}

#[test]
fn t7_over_period_budget_panics() {
    let f = setup(500);
    f.client().spend(&f.recipient, &40, &f.memo());
    f.client().spend(&f.recipient, &40, &f.memo());
    // 80 spent; another 40 is within cap but over the 100 period budget.
    assert!(f.client().try_spend(&f.recipient, &40, &f.memo()).is_err());
    assert_eq!(f.client().state(), (420, 80, 20, false));
}

#[test]
fn t8_period_resets_after_period_ledgers() {
    let f = setup(500);
    f.client().spend(&f.recipient, &40, &f.memo());
    f.client().spend(&f.recipient, &40, &f.memo());
    f.env.ledger().set_sequence_number(110); // +10 ledgers = new period
    // state() must already report the rolled period before any new spend.
    assert_eq!(f.client().state(), (420, 0, 100, false));
    f.client().spend(&f.recipient, &40, &f.memo());
    assert_eq!(f.client().state(), (380, 40, 60, false));
}

#[test]
fn t9_expired_guard_panics() {
    let f = setup(500);
    f.env.ledger().set_sequence_number(1000); // >= expiry
    assert!(f.client().try_spend(&f.recipient, &10, &f.memo()).is_err());
    assert_eq!(f.token().balance(&f.recipient), 0);
}

#[test]
fn t10_non_positive_amount_panics() {
    let f = setup(500);
    assert!(f.client().try_spend(&f.recipient, &0, &f.memo()).is_err());
    assert!(f.client().try_spend(&f.recipient, &-5, &f.memo()).is_err());
}

#[test]
fn t11_revoke_refunds_and_blocks_spend() {
    let f = setup(500);
    f.client().spend(&f.recipient, &30, &f.memo());
    let owner_before = f.token().balance(&f.owner);
    f.client().revoke();
    assert_eq!(f.token().balance(&f.contract_id), 0);
    assert_eq!(f.token().balance(&f.owner), owner_before + 470);
    assert_eq!(f.client().state(), (0, 30, 70, true));
    assert!(f.client().try_spend(&f.recipient, &10, &f.memo()).is_err());
}

#[test]
fn t12_non_owner_revoke_and_set_allowlist_fail() {
    let f = setup(500);
    let res = f
        .client()
        .mock_auths(&[MockAuth {
            address: &f.other,
            invoke: &MockAuthInvoke {
                contract: &f.contract_id,
                fn_name: "revoke",
                args: ().into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .try_revoke();
    assert!(res.is_err());

    let allowlist: Vec<Address> = vec![&f.env, f.other.clone()];
    let res = f
        .client()
        .mock_auths(&[MockAuth {
            address: &f.other,
            invoke: &MockAuthInvoke {
                contract: &f.contract_id,
                fn_name: "set_allowlist",
                args: (allowlist.clone(),).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .try_set_allowlist(&allowlist);
    assert!(res.is_err());
    // Guard untouched: not revoked, original recipient still spendable.
    f.env.mock_all_auths();
    f.client().spend(&f.recipient, &10, &f.memo());
    assert_eq!(f.token().balance(&f.recipient), 10);
}

#[test]
fn t13_spend_over_balance_fails_state_unchanged() {
    let f = setup(30); // balance 30 < cap 40 <= budget 100
    assert!(f.client().try_spend(&f.recipient, &40, &f.memo()).is_err());
    assert_eq!(f.client().state(), (30, 0, 100, false));
    assert_eq!(f.token().balance(&f.recipient), 0);
}

#[test]
fn t14_state_after_spend_roll_and_revoke() {
    let f = setup(500);
    assert_eq!(f.client().state(), (500, 0, 100, false));
    f.client().spend(&f.recipient, &25, &f.memo());
    assert_eq!(f.client().state(), (475, 25, 75, false));
    f.env.ledger().set_sequence_number(115); // period elapsed
    assert_eq!(f.client().state(), (475, 0, 100, false));
    f.client().revoke();
    assert_eq!(f.client().state(), (0, 0, 100, true));
}

#[test]
fn t15_init_without_owner_auth_fails() {
    // Fresh, uninitialized contract. Only a non-owner address authorizes
    // this init invocation; the contract requires the named owner's auth,
    // so initializing on the owner's behalf must fail and leave the
    // contract uninitialized (the real owner can still init afterwards).
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let other = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let contract_id = env.register(AgentSpendGuard, ());
    let client = AgentSpendGuardClient::new(&env, &contract_id);

    let res = client
        .mock_auths(&[MockAuth {
            address: &other,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "init",
                args: (
                    owner.clone(),
                    agent.clone(),
                    token_id.clone(),
                    100i128,
                    40i128,
                    10u32,
                    1000u32,
                )
                    .into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_init(&owner, &agent, &token_id, &100, &40, &10, &1000);
    assert!(res.is_err());

    // Not initialized by the blocked attempt: owner-authorized init works.
    env.mock_all_auths();
    client.init(&owner, &agent, &token_id, &100, &40, &10, &1000);
    assert_eq!(client.state(), (0, 0, 100, false));
}

#[test]
fn t16_period_anchor_at_ledger_zero_and_huge_budget_no_overflow() {
    // First spend lands on ledger 0: period_start stays 0, which must be
    // read as "anchored at 0" (spent > 0), not as "not started yet".
    // Otherwise the next period never resets (sentinel collision).
    let f = setup(500); // period 10 ledgers, expiry 1000
    f.env.ledger().set_sequence_number(0);
    f.client().spend(&f.recipient, &40, &f.memo());
    f.env.ledger().set_sequence_number(9);
    assert_eq!(f.client().state(), (460, 40, 60, false));
    f.env.ledger().set_sequence_number(10); // one full period after anchor 0
    assert_eq!(f.client().state(), (460, 0, 100, false));
    f.client().spend(&f.recipient, &40, &f.memo());
    assert_eq!(f.client().state(), (420, 40, 60, false));

    // Budget/cap at i128::MAX: spent + amount must not overflow-panic;
    // the block reason has to stay over_period_budget, state unchanged.
    let g = setup_params(i128::MAX, i128::MAX, 10, 1000, 500);
    g.client().spend(&g.recipient, &1, &g.memo());
    // try_spend hides the panic message, so call directly and read the
    // panic payload: it must be the policy reason, not an arithmetic
    // overflow trap from spent + amount.
    let memo = g.memo();
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        g.client().spend(&g.recipient, &i128::MAX, &memo)
    }));
    let payload = res.expect_err("spend over a MAX budget must panic");
    let message = payload
        .downcast_ref::<&str>()
        .map(|m| std::string::String::from(*m))
        .or_else(|| payload.downcast_ref::<std::string::String>().cloned())
        .unwrap_or_default();
    assert!(
        message.contains("over_period_budget"),
        "expected over_period_budget, got panic: {message}"
    );
    assert_eq!(g.client().state(), (499, 1, i128::MAX - 1, false));
    assert_eq!(g.token().balance(&g.recipient), 1);
}

#[test]
fn t17_uninitialized_calls_fail_and_revoke_recovers_late_top_ups() {
    // Before init every entry point must fail without moving funds, and
    // the failed calls must not brick the contract (init still works).
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let recipient = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    token::StellarAssetClient::new(&env, &token_id).mint(&owner, &10_000);
    let contract_id = env.register(AgentSpendGuard, ());
    let client = AgentSpendGuardClient::new(&env, &contract_id);
    let memo = String::from_str(&env, "test");
    assert!(client.try_spend(&recipient, &10, &memo).is_err());
    assert!(client.try_top_up(&owner, &10).is_err());
    assert!(client.try_state().is_err());
    assert!(client.try_revoke().is_err());
    let allowlist: Vec<Address> = vec![&env, recipient.clone()];
    assert!(client.try_set_allowlist(&allowlist).is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&owner), 10_000);
    client.init(&owner, &agent, &token_id, &100, &40, &10, &1000);
    assert_eq!(client.state(), (0, 0, 100, false));

    // top_up after revoke is accepted but recoverable: a second revoke
    // refunds it; spends stay blocked throughout.
    let f = setup(500);
    f.client().spend(&f.recipient, &30, &f.memo());
    let owner_before = f.token().balance(&f.owner);
    f.client().revoke();
    assert_eq!(f.token().balance(&f.owner), owner_before + 470);
    f.client().top_up(&f.owner, &50);
    assert_eq!(f.client().state(), (50, 30, 70, true));
    assert!(f.client().try_spend(&f.recipient, &10, &f.memo()).is_err());
    f.client().revoke();
    assert_eq!(f.token().balance(&f.contract_id), 0);
    assert_eq!(f.token().balance(&f.owner), owner_before + 470);

    // Same after expiry: spend blocked, top_up + revoke still recover all.
    let g = setup(500);
    g.env.ledger().set_sequence_number(1000); // == expiry
    assert!(g.client().try_spend(&g.recipient, &10, &g.memo()).is_err());
    g.client().top_up(&g.owner, &10);
    let g_owner_before = g.token().balance(&g.owner);
    g.client().revoke();
    assert_eq!(g.token().balance(&g.contract_id), 0);
    assert_eq!(g.token().balance(&g.owner), g_owner_before + 510);
}

#[test]
fn t18_exact_boundaries_and_multi_period_skip() {
    // Exact cap + exact budget are approved; 1 base unit more is not.
    let f = setup(500); // budget 100, cap 40
    f.client().spend(&f.recipient, &40, &f.memo());
    f.client().spend(&f.recipient, &40, &f.memo());
    f.client().spend(&f.recipient, &20, &f.memo());
    assert_eq!(f.client().state(), (400, 100, 0, false));
    assert!(f.client().try_spend(&f.recipient, &1, &f.memo()).is_err());

    // Multi-period skip keeps the phase anchored at the first spend
    // (ledger 100, period 10): jumping to 135 rolls to start 130, so the
    // next reset is at 140, not 145.
    let g = setup(500);
    g.client().spend(&g.recipient, &40, &g.memo()); // anchor 100
    g.env.ledger().set_sequence_number(135);
    assert_eq!(g.client().state(), (460, 0, 100, false));
    g.client().spend(&g.recipient, &40, &g.memo());
    g.client().spend(&g.recipient, &40, &g.memo());
    g.env.ledger().set_sequence_number(139);
    assert!(g.client().try_spend(&g.recipient, &40, &g.memo()).is_err());
    g.env.ledger().set_sequence_number(140);
    assert_eq!(g.client().state(), (380, 0, 100, false));
    g.client().spend(&g.recipient, &40, &g.memo());
    assert_eq!(g.client().state(), (340, 40, 60, false));

    // Last live ledger is expiry - 1; expiry itself blocks (see t9).
    let h = setup(500);
    h.env.ledger().set_sequence_number(999);
    h.client().spend(&h.recipient, &10, &h.memo());
    assert_eq!(h.token().balance(&h.recipient), 10);
}
