//! AgentSpend Guard — on-chain spending policy for an AI agent's wallet.
//!
//! The owner funds this contract and sets the rules; the agent can only spend
//! through `spend`, which enforces: designated agent only, recipient
//! allowlist, per-transaction cap, per-period budget (auto-resetting by
//! ledger sequence), expiry, and instant owner revoke.
//!
//! Units: all amounts (`period_budget`, `per_tx_cap`, `top_up`/`spend`
//! `amount`, and the `state()` values) are integer counts of the token's
//! smallest unit — stroops for XLM (1 XLM = 10_000_000 stroops; Stellar
//! assets use 7 decimals, so 1 USDC = 10_000_000 base units). E.g. a
//! 50 USDC/day budget is `period_budget = 500_000_000`, not `50`.
//!
//! Status (15 December 2026): implemented and unit-tested offline against
//! soroban-sdk testutils (`cargo test`); not yet deployed to testnet.
//! The policy rules mirror app/src/policy.js, which is unit-tested offline.

#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env, String, Vec};

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Owner,
    Agent,
    Token,
    PeriodBudget,
    PerTxCap,
    PeriodLedgers,
    ExpiryLedger,
    Allowlist,
    SpentThisPeriod,
    PeriodStartLedger,
    Revoked,
}

#[contract]
pub struct AgentSpendGuard;

#[contractimpl]
impl AgentSpendGuard {
    /// One-time setup. `period_ledgers` ~17280 ≈ 1 day at 5s/ledger.
    /// `period_budget`/`per_tx_cap` are in the token's smallest unit
    /// (stroops for XLM, base units for USDC — see module docs): a
    /// 50 USDC/day budget is `period_budget = 500_000_000`, not `50`.
    pub fn init(
        env: Env,
        owner: Address,
        agent: Address,
        token: Address,
        period_budget: i128,
        per_tx_cap: i128,
        period_ledgers: u32,
        expiry_ledger: u32,
    ) {
        // The named owner must authorize initialization; nobody can
        // initialize the guard on someone else's behalf.
        owner.require_auth();
        if env.storage().instance().has(&DataKey::Owner) {
            panic!("already initialized");
        }
        assert!(period_budget > 0 && per_tx_cap > 0 && per_tx_cap <= period_budget);
        assert!(period_ledgers > 0, "bad_period_ledgers");
        assert!(expiry_ledger > env.ledger().sequence(), "bad_expiry_ledger");
        let s = env.storage().instance();
        s.set(&DataKey::Owner, &owner);
        s.set(&DataKey::Agent, &agent);
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::PeriodBudget, &period_budget);
        s.set(&DataKey::PerTxCap, &per_tx_cap);
        s.set(&DataKey::PeriodLedgers, &period_ledgers);
        s.set(&DataKey::ExpiryLedger, &expiry_ledger);
        s.set(&DataKey::Allowlist, &Vec::<Address>::new(&env));
        s.set(&DataKey::SpentThisPeriod, &0i128);
        s.set(&DataKey::PeriodStartLedger, &0u32);
        s.set(&DataKey::Revoked, &false);
    }

    pub fn set_allowlist(env: Env, recipients: Vec<Address>) {
        Self::require_owner(&env);
        env.storage().instance().set(&DataKey::Allowlist, &recipients);
    }

    /// Fund the guard. Anyone may top up; only policy-approved spends leave.
    pub fn top_up(env: Env, from: Address, amount: i128) {
        from.require_auth();
        assert!(amount > 0);
        let token_id: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token_id)
            .transfer(&from, &env.current_contract_address(), &amount);
    }

    /// The agent's only way to spend. Panics with a reason when blocked.
    pub fn spend(env: Env, to: Address, amount: i128, memo: String) {
        let s = env.storage().instance();
        let agent: Address = s.get(&DataKey::Agent).unwrap();
        agent.require_auth();

        if s.get::<_, bool>(&DataKey::Revoked).unwrap() {
            panic!("guard_revoked");
        }
        let ledger = env.ledger().sequence();
        if ledger >= s.get::<_, u32>(&DataKey::ExpiryLedger).unwrap() {
            panic!("guard_expired");
        }
        assert!(amount > 0, "bad_amount");

        let allowlist: Vec<Address> = s.get(&DataKey::Allowlist).unwrap();
        if !allowlist.contains(&to) {
            panic!("recipient_not_allowlisted");
        }
        if amount > s.get::<_, i128>(&DataKey::PerTxCap).unwrap() {
            panic!("over_per_tx_cap");
        }

        // Roll the budget period forward if it has elapsed.
        let period_ledgers: u32 = s.get(&DataKey::PeriodLedgers).unwrap();
        let mut period_start: u32 = s.get(&DataKey::PeriodStartLedger).unwrap();
        let mut spent: i128 = s.get(&DataKey::SpentThisPeriod).unwrap();
        // period_start == 0 with spent == 0 means "no spend yet" (anchor
        // the period at this ledger). period_start == 0 with spent > 0
        // means the first spend landed on ledger 0 and 0 is the anchor;
        // treating it as unstarted would never reset that period.
        if period_start == 0 && spent == 0 {
            period_start = ledger;
        } else if ledger - period_start >= period_ledgers {
            let periods = (ledger - period_start) / period_ledgers;
            period_start += periods * period_ledgers;
            spent = 0;
        }
        // Compare as amount > budget - spent (spent <= budget always):
        // spent + amount could overflow i128 for a near-MAX budget and
        // panic with an arithmetic error instead of over_period_budget.
        let budget: i128 = s.get(&DataKey::PeriodBudget).unwrap();
        if amount > budget - spent {
            panic!("over_period_budget");
        }

        // Record the spend before transferring (checks-effects-
        // interactions); if the transfer fails the whole invocation
        // rolls back, so state is unchanged on failure.
        s.set(&DataKey::PeriodStartLedger, &period_start);
        s.set(&DataKey::SpentThisPeriod, &(spent + amount));

        let token_id: Address = s.get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token_id)
            .transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish(
            (soroban_sdk::symbol_short!("spend"), to),
            (amount, memo, ledger),
        );
    }

    /// Owner freeze: blocks all spends and refunds the remaining balance.
    pub fn revoke(env: Env) {
        Self::require_owner(&env);
        let s = env.storage().instance();
        s.set(&DataKey::Revoked, &true);
        let owner: Address = s.get(&DataKey::Owner).unwrap();
        let token_id: Address = s.get(&DataKey::Token).unwrap();
        let client = token::Client::new(&env, &token_id);
        let balance = client.balance(&env.current_contract_address());
        if balance > 0 {
            client.transfer(&env.current_contract_address(), &owner, &balance);
        }
    }

    /// (balance, spent_this_period, remaining_this_period, revoked)
    pub fn state(env: Env) -> (i128, i128, i128, bool) {
        let s = env.storage().instance();
        let token_id: Address = s.get(&DataKey::Token).unwrap();
        let balance = token::Client::new(&env, &token_id).balance(&env.current_contract_address());
        // Mirror policy.js state(): report the period rolled to the current
        // ledger, even if no spend has happened since the period elapsed.
        let mut spent: i128 = s.get(&DataKey::SpentThisPeriod).unwrap();
        let period_start: u32 = s.get(&DataKey::PeriodStartLedger).unwrap();
        let period_ledgers: u32 = s.get(&DataKey::PeriodLedgers).unwrap();
        let ledger = env.ledger().sequence();
        // No period_start != 0 guard: a first spend on ledger 0 anchors
        // the period at 0, and spent is 0 before any spend anyway.
        if period_ledgers > 0
            && ledger >= period_start
            && ledger - period_start >= period_ledgers
        {
            spent = 0;
        }
        let budget: i128 = s.get(&DataKey::PeriodBudget).unwrap();
        let revoked: bool = s.get(&DataKey::Revoked).unwrap();
        (balance, spent, budget - spent, revoked)
    }

    fn require_owner(env: &Env) {
        let owner: Address = env.storage().instance().get(&DataKey::Owner).unwrap();
        owner.require_auth();
    }
}

#[cfg(test)]
mod test;
