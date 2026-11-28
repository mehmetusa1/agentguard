#!/usr/bin/env bash
# Deploys (or upgrades) the built SBPFv3 program on Solana TESTNET. Run build-and-test.sh first.
set -euo pipefail

# Agave 4.x CLI: testnet only accepts SBPFv3 programs (SIMD-0500)
AGAVE4="$HOME/.local/share/solana/install/releases/stable-d0fa2d44a6c445c0f17ef1732ec8b19b557865ce/solana-release/bin"
export PATH="$AGAVE4:$HOME/.cargo/bin:$HOME/.avm/bin:$HOME/.local/bin:$PATH"
RPC="https://api.testnet.solana.com"

cd "$HOME/agentguard-build"
WALLET=$(solana address)
PROGRAM_ID=$(solana address -k target/deploy/agentguard-keypair.json)
echo "Deploy wallet: $WALLET"
echo "Program ID:    $PROGRAM_ID"

BAL=$(solana balance --lamports --url "$RPC" | awk '{print $1}')
if [ "${BAL:-0}" -lt 3000000000 ]; then
  echo "Not enough testnet SOL ($BAL lamports). Trying an airdrop..."
  solana airdrop 2 --url "$RPC" || true
  sleep 3
  BAL=$(solana balance --lamports --url "$RPC" | awk '{print $1}')
fi
if [ "${BAL:-0}" -lt 3000000000 ]; then
  echo "NEED_TESTNET_SOL_FOR_WALLET=$WALLET (https://faucet.solana.com)"
  exit 2
fi

solana program deploy target/deploy/agentguard.so \
  --program-id target/deploy/agentguard-keypair.json \
  --url "$RPC"
solana program show "$PROGRAM_ID" --url "$RPC"
echo "TESTNET_DEPLOY_OK=$PROGRAM_ID"
