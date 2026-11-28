#!/usr/bin/env bash
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

echo "[1/5] Checking Rust..."
if [ ! -f "$HOME/.cargo/env" ]; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable
fi
# shellcheck disable=SC1091
source "$HOME/.cargo/env"
rustc --version

echo "[2/5] Checking Solana (Agave) CLI..."
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$HOME/.avm/bin:$HOME/.local/bin:$PATH"
if ! command -v solana >/dev/null 2>&1; then
  sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
  export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
fi
solana --version
solana config set --url https://api.testnet.solana.com
if [ ! -f "$HOME/.config/solana/id.json" ]; then
  solana-keygen new --no-bip39-passphrase --silent --outfile "$HOME/.config/solana/id.json"
fi
echo "WSL Solana pubkey: $(solana address)"

echo "[3/5] Checking Node.js v22..."
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://nodejs.org/dist/v22.14.0/node-v22.14.0-linux-x64.tar.xz -o /tmp/node.tar.xz
  mkdir -p "$HOME/.local"
  tar -xJf /tmp/node.tar.xz -C "$HOME/.local" --strip-components=1
  rm -f /tmp/node.tar.xz
fi
node -v

echo "[4/5] Checking Anchor CLI (0.31.1 via AVM)..."
if ! command -v avm >/dev/null 2>&1; then
  cargo install --git https://github.com/coral-xyz/anchor avm --locked --force
fi
avm install 0.31.1
avm use 0.31.1
anchor --version

echo "[5/5] Persisting PATH in ~/.bashrc..."
if ! grep -q 'solana/install/active_release/bin' "$HOME/.bashrc" 2>/dev/null; then
  cat >> "$HOME/.bashrc" << 'EOF'
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$HOME/.avm/bin:$HOME/.local/bin:$PATH"
EOF
fi

echo "TOOLCHAIN_READY"
