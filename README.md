# Meteora Constant Product AMM (DAMM v2)

MCPA is a brand new AMM program of Meteora that includes almost all features from dynamic-amm v1 with new features:

- Fixed hot account issue from dynamic-amm v1, each pool includes a set of unique accounts for swap instruction (no shared accounts between 2 pools)
- Support for token2022. All token2022 with metadata pointer and transfer fee extensions are supported permissionlessly. Token mints with other extensions can be whitelisted by Meteora's admin
- Fee is not compounded on LP, which allows us to implement many cool features like: collecting fee only in one token (aka SOL), position NFT, creating permanent lock for position but still being able to claim fee
- Support for base fee scheduler and dynamic fee. In fee scheduler we support 2 modes: linear or exponential, while dynamic fee is based on volatility when users trade with the pool
- Support for a minimal version of concentrated liquidity, where the pool is constant-product but has a price range, allowing liquidity to be more concentrated, hence bringing more volume to pool

## Endpoints

### Admin

- create_operator_account: create an operator account for a whitelisted address with a permission bitmask (see `OperatorPermission`)
- close_operator_account: close an operator account (signed by the admin or by the operator itself)

### Operator (requires the listed `OperatorPermission`)

- create_config (`CreateConfigKey`): create a static config key that includes all pre-defined parameters when user create pools with that config key.
- create_dynamic_config (`CreateConfigKey`): create a dynamic config key that only define pool creator authority.
- close_config (`RemoveConfigKey`): close a config key
- create_token_badge (`CreateTokenBadge`): whitelist token mint, that has non-permissionless extensions (token2022)
- close_token_badge (`CloseTokenBadge`): remove a token badge
- set_pool_status (`SetPoolStatus`): enable or disable pools. If pool is disabled, user can only be able to withdraw, can't add liquidity or swap
- update_pool_fees (`UpdatePoolFees`): update the base fee or dynamic fee of a pool
- fix_pool_fee_params (`UpdatePoolFees`): fix the fee parameters of a pool
- zero_pool_rate_limiter (`FixPool`): reset a pool's rate limiter fee
- initialize_circuit_breaker / close_circuit_breaker (`CircuitBreaker`): pause or resume groups of program actions
- initialize_reward (`InitializeReward`): initialize an on-chain liquidity mining for a pool. The pool creator can also call it for reward index 0
- update_reward_funder (`UpdateRewardFunder`): update a whitelisted address to fund rewards for on-chain liquidity mining. The pool creator can also call it for reward index 0
- update_reward_duration (`UpdateRewardDuration`): update reward duration for liquidity mining. The pool creator can also call it for reward index 0

### Keeper to claim protocol fee

- claim_protocol_fee2: claim protocol fee through the protocol_fee program (signed by protocol_fee_authority)

### Token team (who run on-chain liquidity mining)

- fund_reward: fund reward for on-chain liquidity mining (signed by the reward funder)
- withdraw_ineligible_reward: withdraw ineligible reward (signed by the reward funder)
- withdraw_dead_liquidity_reward: withdraw reward accrued to the pool's `DEAD_LIQUIDITY` share (signed by the reward funder)

### Token deployer

- initialize_pool: create a new pool from a static config key
- initialize_pool_with_dynamic_config: create a new pool from a dynamic config key
- initialize_customizable_pool: create a new pool with customizable parameters, should be only used by token deployer, that token can't be leaked.

### Liquidity provider

- create_position: create a new position nft, that holds liquidity that owner will deposit later
- add_liquidity: add liquidity to a pool
- remove_liquidity: remove liquidity from a pool
- remove_all_liquidity: remove all liquidity from a pool
- close_position: close an empty position and its position nft
- claim_position_fee: claim position fee
- lock_position: lock position with a vesting schedule
- lock_inner_position: lock position with a vesting schedule stored inside the position account
- refresh_vesting: refresh vesting schedule
- permanent_lock_position: lock position permanently
- claim_reward: claim rewards from on-chain liquidity mining
- split_position / split_position2: move a share of a position's liquidity, fees and rewards into another position
- update_delegate_permission: set which actions a position delegate may perform (see `PositionDelegatePermission`)

### Trading bot/ user swap with pools

- swap: swap with the pool (exact in)
- swap2: swap with the pool in exact in, partial fill or exact out mode

## Config key state

- vault_config_key: alpha-vault address that is able to buy pool before activation_point
- pool_creator_authority: if this address is non-default, then only this address can create pool with that config key (for launchpad)
- pool_fees: includes base fee scheduler, dynamic-fee, protocol fee percent, and referral fee percent configuration
- activation_type: determines whether pools are run in slot or timestamp
- collect_fee_mode: determines whether pool should collect fees in both tokens or only one token
- sqrt_min_price: square root of min price for pools
- sqrt_max_price: square root of max price for pools

## Development

### Toolchain

| Tool           | Version                                                     |
| -------------- | ----------------------------------------------------------- |
| Rust           | `1.95.0` (pinned via `rust-toolchain.toml`)                 |
| Solana (Agave) | `4.1.2` (declared in `Anchor.toml`)                         |
| Anchor         | `1.2.1` (declared in `Anchor.toml`), `solana-v4` crates     |
| platform-tools | `v1.57`, building for SBPF `v3` (set in `package.json`)     |
| Node.js        | `>= 20.18` (required by `@solana/kit`, used by LiteSVM 1.x) |
| Bun            | latest stable                                               |

### Build

Program

```
anchor build --ignore-keys --tools-version v1.57 --arch v3
```

Solana verifiable build

```
solana-verify build --library-name cp_amm --arch v3 --cargo-build-sbf-args="--tools-version v1.57"
```

### Test

```
bun install
bun run build-local-test
```

## Deployments

- Mainnet-beta: cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG
- Devnet: cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG

## Audits

The program has been audited. You can find the audit report [here](https://docs.meteora.ag/resources/audits#id-2.-damm-v2).
