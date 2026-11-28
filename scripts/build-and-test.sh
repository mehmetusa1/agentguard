#!/usr/bin/env bash
# Copies the Windows workspace to the WSL build dir, builds the contract as SBPFv3,
# deploys it to a fresh local validator through the real upgradeable loader, runs the
# Anchor tests against it and copies only the build output (.so + IDL) back.
# Source files flow one way (Windows -> WSL), so nothing here overwrites your edits.
#
# Why SBPFv3 + Agave 4.x tools: testnet has SIMD-0500 active (no new SBPF v0/v1/v2
# deployments), and Anchor's genesis program loading can't run v3 programs, so the
# tests deploy through the loader like testnet does.
set -euo pipefail

AGAVE4="$HOME/.local/share/solana/install/releases/stable-d0fa2d44a6c445c0f17ef1732ec8b19b557865ce/solana-release/bin"
export PATH="$AGAVE4:$HOME/.cargo/bin:$HOME/.avm/bin:$HOME/.local/bin:$PATH"
WIN_DIR="/mnt/c/Users/mehmet/Desktop/agentguard"
BUILD_DIR="$HOME/agentguard-build"
PROGRAM_ID="Ds4eE9epLCkZxLrjMSCoRbT7fR9DpnQQJB86WCmj2PyK"
LOCAL="http://localhost:8899"

echo "[1/5] Syncing sources to $BUILD_DIR ($(solana --version))"
mkdir -p "$BUILD_DIR/programs/agentguard/src" "$BUILD_DIR/tests"
for f in Anchor.toml Cargo.toml Cargo.lock package.json tsconfig.json; do
  cp "$WIN_DIR/$f" "$BUILD_DIR/$f"
done
cp "$WIN_DIR/programs/agentguard/Cargo.toml" "$BUILD_DIR/programs/agentguard/"
cp "$WIN_DIR/programs/agentguard/src/lib.rs" "$BUILD_DIR/programs/agentguard/src/"
cp "$WIN_DIR/tests/agentguard.ts" "$BUILD_DIR/tests/"

cd "$BUILD_DIR"
[ -d node_modules ] || npm install --no-audit --no-fund

echo "[2/5] Building IDL and SBPFv3 program (keypair stays in $BUILD_DIR/target/deploy)"
anchor idl build -o target/idl/agentguard.json > /dev/null
(cd programs/agentguard && cargo build-sbf --arch v3 --sbf-out-dir "$BUILD_DIR/target/deploy")

echo "[3/5] Deploying to a fresh local validator through the loader"
pkill -f solana-test-validator || true
sleep 2
solana-test-validator --reset --quiet --ledger "$BUILD_DIR/.anchor/test-ledger-v3" > /dev/null 2>&1 &
VALIDATOR=$!
trap 'kill $VALIDATOR 2>/dev/null || true' EXIT
sleep 10
solana airdrop 50 --url "$LOCAL" > /dev/null
solana program deploy target/deploy/agentguard.so --program-id target/deploy/agentguard-keypair.json --url "$LOCAL" > /dev/null

echo "[4/5] Running the Anchor tests"
anchor test --skip-build --skip-deploy --skip-local-validator --provider.cluster localnet

echo "[5/5] Copying .so and IDL back to Windows"
mkdir -p "$WIN_DIR/target/idl" "$WIN_DIR/target/deploy"
cp target/idl/agentguard.json "$WIN_DIR/target/idl/agentguard.json"
cp target/deploy/agentguard.so "$WIN_DIR/target/deploy/agentguard.so"
echo "BUILD_AND_TEST_OK program=$PROGRAM_ID"
