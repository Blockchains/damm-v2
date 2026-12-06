# Sol.College Devnet lab: Meteora DAMM v2

Sol.College's own deployment of this program (`cp-amm` 0.2.6) on **Solana Devnet**. The lesson at https://sol.college/explore/meteora-damm-v2/ and the app at https://sol.college/dapps/meteora-damm-v2/ both use it.

## What changed from upstream

There is one off-by-default Cargo feature, `solcollege-devnet` (`programs/cp-amm/Cargo.toml`). With it, `lib.rs` declares this deployment's program id and `instructions/admin/auth.rs` makes the lab deployer the admin. Every PDA (pool authority, event authority) follows from the program id. Without the feature the program is upstream, byte for byte, with upstream ids.

Devnet now rejects new SBPF v0, v1 and v2 programs (SIMD-0500), so the program is built for SBPF v3:

```
cd programs/cp-amm && cargo-build-sbf --tools-version v1.54 --features solcollege-devnet --arch v3   # Agave 4.1 toolchain
```

The build is `cp_amm.so`, 1,296,056 bytes, sha256 `f52fb2d2952693e45d2f67117148cc2845be00a29229e0002344c03f4dd476dc`. To build the IDL, run `scripts/idl-build.sh`, which gives the same output as `anchor idl build` (the script explains why that command isn't used). `cargo test -p cp-amm --features solcollege-devnet --lib` runs the program's 61 Rust unit tests, which pass.

## Deployment (Devnet)

| | Address |
|---|---|
| Program | `EJreiEgahEzb5fjakb5bS1kz4TFGxk6mPezTWvc5od17` |
| Operator (lab deployer, CreateConfigKey) | `215NpdjJrjWzjdyUw8k9hgoQQXjcrf5YS8RZjTwuUf8e` |
| Static config (index 0: flat 0.25% base fee, full price range, fees in both tokens) | `5YMLhxGKk6fh6B5eQSLvnMy4YGbNKREPAFeP8eCte46j` |
| SOL/scUSDC pool | `44uZMymm1CNrefQ8k63rcvJsTtBabrEJxER3a3BEqLWn` |
| Token A vault (WSOL) / token B vault (scUSDC) | `CFBwfMu3Rq41K2jvYxoydwBcYyTRw4iaWBPfnCFozSFf` / `5Wr32GHW9DgVAe4ezY5cM9XsULP35Yv9KnoikfjSdtAp` |
| Pool authority (PDA) | `BYmHWu7QYCnSBm2pb2MnP6GAeyTg3ew6NSCtuC1FYEj6` |
| Event authority (PDA, also the circuit breaker's address) | `VKsbU5MWWQ5CPWAZwpquGcWEHN24AcifxcLfqQRmTJh` |
| Pool creator position | `D4FaY462Bd8kPHg97NEbeky6eqAtwidDFJvjLEUR5NyS` (NFT `JDhzZmyXHe27kwugZjze8F1zvVd2tVerfaqZDEUkJo7Z`) |
| scUSDC (practice quote token, shared with the Sol.College Orca and Raydium labs) | `8i2keWjdoHm1ZHzSqkrSXUHxRW1nxmhQZEitnmBAz5hb` |

The pool was seeded with 40 Devnet SOL and 6,000 scUSDC (150 scUSDC per SOL). Token A is SOL and token B is scUSDC.

## Scripts (`scripts/`)

Run `npm install`, then `node bootstrap.mjs all`. If the operator, config and pool are missing, it creates them. Then it runs the proof flow. A practice identity swaps exact-in both ways and exact-out (`swap2`), opens a position NFT, adds liquidity, claims its fee share, and removes half. Four rejections land on chain: slippage, create_config from a non-operator, removing more liquidity than the position holds, and claiming another wallet's position fees. Each step appends a line to `scripts/logs/`. Quotes come from `@meteora-ag/cp-amm-sdk` math and are checked against the amounts actually received. `state.json` holds public addresses only. Keys stay in `~/.config/solcollege-damm/` and the Solana CLI keypair, and they are never printed.

## App (`app/`)

The app is Vite with plain TypeScript, and Wallet Standard connects Phantom, Solflare and Backpack. Every instruction is built from `idl.json` with `@coral-xyz/anchor` 0.32.1. Quotes and liquidity amounts come from `@meteora-ag/cp-amm-sdk` 1.5.1, whose instruction builders aren't used because they target Meteora's own program id.

The app can:
- swap either way with a 1% slippage floor
- open a position and add to it
- claim fees
- remove any percent of liquidity

Removing 100% also claims the fees, closes the position and burns its NFT. SOL is wrapped and unwrapped inside the same transaction. `npm install && npm run build` writes `dist/` for `/dapps/meteora-damm-v2/`.
