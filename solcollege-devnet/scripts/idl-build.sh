#!/usr/bin/env bash
# Build solcollege-devnet/idl.json without `anchor idl build`, which (Anchor CLI 1.2.1 with this repo's
# rust-toolchain.toml) fails with "toolchain '{toolchain}' is not installed" and, through Anchor.toml
# [toolchain], would switch the machine-wide Solana release. Same output: the program's IDL print test, merged.
set -euo pipefail
cd "$(dirname "$0")/../../programs/cp-amm"
ANCHOR_IDL_BUILD_PROGRAM_PATH=$PWD ANCHOR_IDL_BUILD_RESOLUTION=TRUE ANCHOR_IDL_BUILD_SKIP_LINT=TRUE RUSTFLAGS="-A warnings" \
  cargo test __anchor_private_print_idl --features idl-build,solcollege-devnet -- --show-output --quiet > /tmp/cp_amm-idl-raw.txt
python3 ../../solcollege-devnet/scripts/idl_merge.py /tmp/cp_amm-idl-raw.txt ../../solcollege-devnet/idl.json
cp ../../solcollege-devnet/idl.json ../../solcollege-devnet/app/src/idl.json
