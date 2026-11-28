"use client";

import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

export interface BrowserSolanaProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toBase58: () => string; toBuffer?: () => Buffer } | null;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toBase58: () => string } }>;
  disconnect: () => Promise<void>;
  signAndSendTransaction: (
    tx: Transaction
  ) => Promise<{ signature: string } | string>;
  signMessage?: (
    message: Uint8Array,
    display?: "utf8" | "hex"
  ) => Promise<{ signature: Uint8Array } | Uint8Array>;
  on?: (event: string, cb: (...args: unknown[]) => void) => void;
  off?: (event: string, cb: (...args: unknown[]) => void) => void;
}

export interface DetectedWallet {
  name: "Phantom" | "Solflare" | "Solana Wallet";
  provider: BrowserSolanaProvider;
}

export function detectBrowserWallet(): DetectedWallet | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    phantom?: { solana?: BrowserSolanaProvider };
    solflare?: BrowserSolanaProvider;
    solana?: BrowserSolanaProvider;
  };

  if (w.phantom?.solana?.isPhantom) {
    return { name: "Phantom", provider: w.phantom.solana };
  }
  if (w.solflare?.isSolflare) {
    return { name: "Solflare", provider: w.solflare };
  }
  if (w.solana) {
    return { name: "Solana Wallet", provider: w.solana };
  }
  return null;
}

async function anchorDiscriminator(name: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(`global:${name}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(hash).slice(0, 8);
}

function encodeU64LE(value: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setBigUint64(0, value, true);
  return buf;
}

function concatBytes(...arrays: Uint8Array[]): Buffer {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return Buffer.from(out);
}

function getClientConnection(): Connection {
  return new Connection(
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL || "https://api.testnet.solana.com",
    "confirmed"
  );
}

function encodePubkeyVec(addresses: string[]): Uint8Array {
  const out = new Uint8Array(4 + addresses.length * 32);
  new DataView(out.buffer).setUint32(0, addresses.length, true);
  addresses.forEach((a, i) => out.set(new PublicKey(a).toBytes(), 4 + i * 32));
  return out;
}

export function deriveClientVaultPdas(ownerPubkey: string, programIdStr: string) {
  const owner = new PublicKey(ownerPubkey);
  const programId = new PublicKey(programIdStr);
  const [vaultPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), owner.toBuffer()],
    programId
  );
  const [treasuryPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("treasury"), vaultPda.toBuffer()],
    programId
  );
  return { owner, programId, vaultPda, treasuryPda };
}

export function deriveClientPendingPda(
  vaultPda: PublicKey,
  nonce: number,
  programId: PublicKey
): PublicKey {
  const nonceBytes = encodeU64LE(BigInt(nonce));
  const [pendingPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("pending"), vaultPda.toBuffer(), Buffer.from(nonceBytes)],
    programId
  );
  return pendingPda;
}

async function sendViaBrowserWallet(
  provider: BrowserSolanaProvider,
  ownerPubkey: string,
  ixs: TransactionInstruction[]
): Promise<string> {
  const connection = getClientConnection();
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: new PublicKey(ownerPubkey),
    blockhash,
    lastValidBlockHeight,
  });
  for (const ix of ixs) tx.add(ix);

  const result = await provider.signAndSendTransaction(tx);
  const signature = typeof result === "string" ? result : result.signature;
  await connection.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    "confirmed"
  );
  return signature;
}

const AGENT_MIN_LAMPORTS = 0.01 * LAMPORTS_PER_SOL;
export const AGENT_TOP_UP_LAMPORTS = 0.02 * LAMPORTS_PER_SOL;

/** Signs the sign-in message (not a transaction, no fee). Returns the signature as base64. */
export async function signLoginMessage(provider: BrowserSolanaProvider, message: string): Promise<string> {
  if (!provider.signMessage) throw new Error("Bu cüzdan mesaj imzalamayı desteklemiyor.");
  const result = await provider.signMessage(new TextEncoder().encode(message), "utf8");
  const bytes = result instanceof Uint8Array ? result : result.signature;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export async function signInitializeVaultWithWallet(params: {
  provider: BrowserSolanaProvider;
  ownerPubkey: string;
  agentPubkey: string;
  programId: string;
  txLimitSol: number;
  dailyLimitSol: number;
  allowedDestinations: string[];
  depositSol?: number;
}): Promise<string> {
  const connection = getClientConnection();
  const { owner, programId, vaultPda, treasuryPda } = deriveClientVaultPdas(
    params.ownerPubkey,
    params.programId
  );
  const agent = new PublicKey(params.agentPubkey);
  const existingVault = await connection.getAccountInfo(vaultPda);

  const ixs: TransactionInstruction[] = [];
  if (!existingVault) {
    const disc = await anchorDiscriminator("initialize_vault");
    const data = concatBytes(
      disc,
      encodeU64LE(BigInt(Math.round(params.txLimitSol * LAMPORTS_PER_SOL))),
      encodeU64LE(BigInt(Math.round(params.dailyLimitSol * LAMPORTS_PER_SOL))),
      encodePubkeyVec(params.allowedDestinations.slice(0, 8))
    );
    ixs.push(
      new TransactionInstruction({
        programId,
        keys: [
          { pubkey: owner, isSigner: true, isWritable: true },
          { pubkey: agent, isSigner: false, isWritable: false },
          { pubkey: vaultPda, isSigner: false, isWritable: true },
          { pubkey: treasuryPda, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data,
      })
    );
  }

  // The agent pays its own fees and PendingTx rent; top it up from the owner if it is low
  const agentBalance = await connection.getBalance(agent);
  if (agentBalance < AGENT_MIN_LAMPORTS) {
    ixs.push(
      SystemProgram.transfer({ fromPubkey: owner, toPubkey: agent, lamports: AGENT_TOP_UP_LAMPORTS })
    );
  }

  const depSol = params.depositSol ?? 0.25;
  if (depSol > 0) {
    const depDisc = await anchorDiscriminator("deposit");
    ixs.push(
      new TransactionInstruction({
        programId,
        keys: [
          { pubkey: owner, isSigner: true, isWritable: true },
          { pubkey: vaultPda, isSigner: false, isWritable: false },
          { pubkey: treasuryPda, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: concatBytes(
          depDisc,
          encodeU64LE(BigInt(Math.round(depSol * LAMPORTS_PER_SOL)))
        ),
      })
    );
  }

  return sendViaBrowserWallet(params.provider, params.ownerPubkey, ixs);
}

export async function signApprovePendingWithWallet(params: {
  provider: BrowserSolanaProvider;
  ownerPubkey: string;
  programId: string;
  nonce: number;
  destination: string;
  agentPubkey: string;
}): Promise<string> {
  const { owner, programId, vaultPda, treasuryPda } = deriveClientVaultPdas(
    params.ownerPubkey,
    params.programId
  );
  const pendingPda = deriveClientPendingPda(vaultPda, params.nonce, programId);
  const disc = await anchorDiscriminator("approve_pending_tx");

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vaultPda, isSigner: false, isWritable: false },
      { pubkey: treasuryPda, isSigner: false, isWritable: true },
      { pubkey: pendingPda, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(params.destination), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      // PendingTx rent refund goes back to the agent
      { pubkey: new PublicKey(params.agentPubkey), isSigner: false, isWritable: true },
    ],
    data: Buffer.from(disc),
  });

  return sendViaBrowserWallet(params.provider, params.ownerPubkey, [ix]);
}

export async function signRejectPendingWithWallet(params: {
  provider: BrowserSolanaProvider;
  ownerPubkey: string;
  programId: string;
  nonce: number;
  alsoFreeze: boolean;
  agentPubkey: string;
}): Promise<string> {
  const { owner, programId, vaultPda } = deriveClientVaultPdas(
    params.ownerPubkey,
    params.programId
  );
  const pendingPda = deriveClientPendingPda(vaultPda, params.nonce, programId);
  const disc = await anchorDiscriminator("reject_pending_tx");

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vaultPda, isSigner: false, isWritable: true },
      { pubkey: pendingPda, isSigner: false, isWritable: true },
      // PendingTx rent refund goes back to the agent
      { pubkey: new PublicKey(params.agentPubkey), isSigner: false, isWritable: true },
    ],
    data: concatBytes(disc, new Uint8Array([params.alsoFreeze ? 1 : 0])),
  });

  return sendViaBrowserWallet(params.provider, params.ownerPubkey, [ix]);
}

export async function signSetFrozenWithWallet(params: {
  provider: BrowserSolanaProvider;
  ownerPubkey: string;
  programId: string;
  frozen: boolean;
}): Promise<string> {
  const { owner, programId, vaultPda } = deriveClientVaultPdas(
    params.ownerPubkey,
    params.programId
  );
  const disc = await anchorDiscriminator("set_frozen");

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vaultPda, isSigner: false, isWritable: true },
    ],
    data: concatBytes(disc, new Uint8Array([params.frozen ? 1 : 0])),
  });

  return sendViaBrowserWallet(params.provider, params.ownerPubkey, [ix]);
}

export async function signUpdatePolicyWithWallet(params: {
  provider: BrowserSolanaProvider;
  ownerPubkey: string;
  programId: string;
  txLimitSol: number;
  dailyLimitSol: number;
}): Promise<string> {
  const { owner, programId, vaultPda } = deriveClientVaultPdas(
    params.ownerPubkey,
    params.programId
  );
  const disc = await anchorDiscriminator("update_policy");

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vaultPda, isSigner: false, isWritable: true },
    ],
    data: concatBytes(
      disc,
      encodeU64LE(BigInt(Math.round(params.txLimitSol * LAMPORTS_PER_SOL))),
      encodeU64LE(BigInt(Math.round(params.dailyLimitSol * LAMPORTS_PER_SOL)))
    ),
  });

  return sendViaBrowserWallet(params.provider, params.ownerPubkey, [ix]);
}

export async function signSetAllowedWithWallet(params: {
  provider: BrowserSolanaProvider;
  ownerPubkey: string;
  programId: string;
  address: string;
  allowed: boolean;
}): Promise<string> {
  const { owner, programId, vaultPda } = deriveClientVaultPdas(
    params.ownerPubkey,
    params.programId
  );
  const disc = await anchorDiscriminator(
    params.allowed ? "add_allowed_destination" : "remove_allowed_destination"
  );

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vaultPda, isSigner: false, isWritable: true },
    ],
    data: concatBytes(disc, new PublicKey(params.address).toBytes()),
  });

  return sendViaBrowserWallet(params.provider, params.ownerPubkey, [ix]);
}
