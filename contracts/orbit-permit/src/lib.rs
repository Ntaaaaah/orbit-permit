#![no_std]
//! Orbit Permit — on-chain spending permits for AI agents on Stellar.
//!
//! An owner issues a permit to an agent: a per-call cap, a daily cap, and an
//! allow-list of API endpoints. Before the agent pays a paid API (x402 / MPP),
//! it must `authorize` the spend here. The contract records usage and rejects
//! any payment that would break the permit — the rejection itself is an
//! on-chain transaction the owner can audit.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Env, String, Vec,
};

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum DataKey {
    Permit(Address), // agent -> Permit
    Usage(Address),  // agent -> Usage
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Permit {
    pub owner: Address,
    pub per_call_cap: i128, // stroops / smallest token unit
    pub daily_cap: i128,
    pub endpoints: Vec<String>,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Usage {
    pub day: u64, // ledger timestamp / 86400
    pub spent_today: i128,
    pub calls_today: u32,
    pub total_calls: u32,
    pub total_spent: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NoPermit = 1,
    PermitInactive = 2,
    EndpointNotAllowed = 3,
    OverPerCallCap = 4,
    OverDailyCap = 5,
    InvalidAmount = 6,
    InvalidCap = 7,
}

#[contractevent]
pub struct PermitIssued {
    #[topic]
    pub agent: Address,
    pub owner: Address,
    pub per_call_cap: i128,
    pub daily_cap: i128,
}

#[contractevent]
pub struct SpendApproved {
    #[topic]
    pub agent: Address,
    pub endpoint: String,
    pub amount: i128,
    pub spent_today: i128,
}

#[contract]
pub struct OrbitPermit;

#[contractimpl]
impl OrbitPermit {
    /// Owner issues (or replaces) a spending permit for an agent.
    pub fn issue_permit(
        env: Env,
        owner: Address,
        agent: Address,
        per_call_cap: i128,
        daily_cap: i128,
        endpoints: Vec<String>,
    ) -> Result<(), Error> {
        owner.require_auth();
        if per_call_cap <= 0 || daily_cap < per_call_cap {
            return Err(Error::InvalidCap);
        }
        let permit = Permit {
            owner: owner.clone(),
            per_call_cap,
            daily_cap,
            endpoints,
            active: true,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Permit(agent.clone()), &permit);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Permit(agent.clone()), 120 * 17280, 180 * 17280);
        PermitIssued {
            agent,
            owner,
            per_call_cap,
            daily_cap,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner revokes an agent's permit.
    pub fn revoke_permit(env: Env, owner: Address, agent: Address) -> Result<(), Error> {
        owner.require_auth();
        let mut permit: Permit = env
            .storage()
            .persistent()
            .get(&DataKey::Permit(agent.clone()))
            .ok_or(Error::NoPermit)?;
        if permit.owner != owner {
            return Err(Error::NoPermit);
        }
        permit.active = false;
        env.storage()
            .persistent()
            .set(&DataKey::Permit(agent), &permit);
        Ok(())
    }

    /// Agent asks permission to spend `amount` on `endpoint`.
    /// On success usage is recorded; on failure the transaction is rejected
    /// with a typed error — that rejection is the audit trail.
    pub fn authorize(
        env: Env,
        agent: Address,
        endpoint: String,
        amount: i128,
    ) -> Result<Usage, Error> {
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let permit: Permit = env
            .storage()
            .persistent()
            .get(&DataKey::Permit(agent.clone()))
            .ok_or(Error::NoPermit)?;
        if !permit.active {
            return Err(Error::PermitInactive);
        }
        if !permit.endpoints.contains(&endpoint) {
            return Err(Error::EndpointNotAllowed);
        }
        if amount > permit.per_call_cap {
            return Err(Error::OverPerCallCap);
        }
        let today = env.ledger().timestamp() / 86400;
        let mut usage: Usage = env
            .storage()
            .persistent()
            .get(&DataKey::Usage(agent.clone()))
            .unwrap_or(Usage {
                day: today,
                spent_today: 0,
                calls_today: 0,
                total_calls: 0,
                total_spent: 0,
            });
        if usage.day != today {
            usage.day = today;
            usage.spent_today = 0;
            usage.calls_today = 0;
        }
        if usage.spent_today + amount > permit.daily_cap {
            return Err(Error::OverDailyCap);
        }
        usage.spent_today += amount;
        usage.calls_today += 1;
        usage.total_calls += 1;
        usage.total_spent += amount;
        env.storage()
            .persistent()
            .set(&DataKey::Usage(agent.clone()), &usage);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Usage(agent.clone()), 120 * 17280, 180 * 17280);
        SpendApproved {
            agent,
            endpoint,
            amount,
            spent_today: usage.spent_today,
        }
        .publish(&env);
        Ok(usage)
    }

    pub fn get_permit(env: Env, agent: Address) -> Option<Permit> {
        env.storage().persistent().get(&DataKey::Permit(agent))
    }

    pub fn get_usage(env: Env, agent: Address) -> Option<Usage> {
        env.storage().persistent().get(&DataKey::Usage(agent))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn approve_then_over_limit() {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register(OrbitPermit, ());
        let client = OrbitPermitClient::new(&env, &id);
        let owner = Address::generate(&env);
        let agent = Address::generate(&env);
        let mut endpoints = Vec::new(&env);
        endpoints.push_back(String::from_str(&env, "https://api.example.com/weather"));
        client.issue_permit(&owner, &agent, &100, &150, &endpoints);
        // First spend: approved.
        let usage = client.authorize(
            &agent,
            &String::from_str(&env, "https://api.example.com/weather"),
            &100,
        );
        assert_eq!(usage.spent_today, 100);
        // Second spend would break the daily cap: rejected.
        let err = client.try_authorize(
            &agent,
            &String::from_str(&env, "https://api.example.com/weather"),
            &100,
        );
        assert_eq!(err, Err(Ok(Error::OverDailyCap)));
        // Over per-call cap: rejected.
        let err = client.try_authorize(
            &agent,
            &String::from_str(&env, "https://api.example.com/weather"),
            &101,
        );
        assert_eq!(err, Err(Ok(Error::OverPerCallCap)));
        // Endpoint not on the permit: rejected.
        let err = client.try_authorize(
            &agent,
            &String::from_str(&env, "https://evil.example.com/drain"),
            &1,
        );
        assert_eq!(err, Err(Ok(Error::EndpointNotAllowed)));
    }
}
