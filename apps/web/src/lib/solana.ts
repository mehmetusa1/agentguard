import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
  type AccountMeta,
} from "@solana/web3.js";

// This is a Solana TESTNET project. NEXT_PUBLIC_SOLANA_RPC_URL can point at a local
// validator for testing; explorer links always use the testnet cluster.
const TESTNET_RPC = "https://api.testnet.solana.com";
// Holds the shared agent key (older files also contain an unused demo owner key)
const KEYS_FILE = path.join(process.cwd(), ".agentguard-demo-keys.json");
const PLACEHOLDER_PROGRAM_ID = "AgGuard111111111111111111111111111111111111";
export const MAX_ALLOWED_DESTINATIONS = 8; // must match the program

type ChainResult = { ok: boolean; signature?: string; error?: string };

export function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_SOLANA_RPC_URL || TESTNET_RPC;
}

export function getProgramId(): PublicKey {
  try {
    return new PublicKey(process.env.NEXT_PUBLIC_AGENTGUARD_PROGRAM_ID || PLACEHOLDER_PROGRAM_ID);
  } catch {
    return new PublicKey(PLACEHOLDER_PROGRAM_ID);
  }
}

export function isProgramConfigured(): boolean {
  const raw = process.env.NEXT_PUBLIC_AGENTGUARD_PROGRAM_ID || PLACEHOLDER_PROGRAM_ID;
  return raw !== PLACEHOLDER_PROGRAM_ID && raw.length >= 32;
}

export function getExplorerTxUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=testnet`;
}

export function getConnection(): Connection {
  return new Connection(getRpcUrl(), "confirmed");
}

/** The server's agent key. Every vault that authorizes it lets this server request transfers. */
export function getAgentKeypair(): Keypair {
  const g = globalThis as unknown as { __agentGuardAgent?: Keypair };
  if (g.__agentGuardAgent) return g.__agentGuardAgent;
  let agent: Keypair | null = null;
  // Hosted deploys have no persistent disk: the key must come from the environment, or every
  // restart would create a new agent that existing vaults don't recognise
  const envKey = process.env.AGENT_SECRET_KEY?.trim();
  if (envKey) {
    try {
      agent = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(envKey) as number[]));
    } catch {
      throw new Error("AGENT_SECRET_KEY geçersiz: 64 sayılık JSON dizisi olmalı.");
    }
    g.__agentGuardAgent = agent;
    return agent;
  }
  try {
    if (fs.existsSync(KEYS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(KEYS_FILE, "utf8")) as { agent?: number[] };
      if (parsed.agent) agent = Keypair.fromSecretKey(Uint8Array.from(parsed.agent));
    }
  } catch {
    agent = null;
  }
  if (!agent) {
    agent = Keypair.generate();
    try {
      fs.writeFileSync(KEYS_FILE, JSON.stringify({ agent: Array.from(agent.secretKey) }, null, 2), "utf8");
    } catch {
      // Read-only env: key lives only in memory for this process
    }
  }
  g.__agentGuardAgent = agent;
  return agent;
}

/**
 * Verifies that a signature sent by the browser wallet really is a successful,
 * confirmed transaction on the configured cluster that
 *  - is signed by `ownerPubkey`,
 *  - calls this program's `instructionName`,
 *  - and touches `requiredAccount` (e.g. the PendingTx PDA or the vault PDA).
 * Without this check any string posted as `externalSignature` would be trusted.
 */
export async function verifyOwnerSignedInstruction(params: {
  signature: string;
  ownerPubkey: string;
  instructionName: string;
  requiredAccount: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isProgramConfigured()) {
    return { ok: false, error: "Program yapılandırılmadığı için cüzdan imzası doğrulanamaz." };
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(params.signature)) {
    return { ok: false, error: "Geçersiz imza biçimi." };
  }

  const connection = getConnection();
  const programId = getProgramId();
  const owner = new PublicKey(params.ownerPubkey);
  const required = new PublicKey(params.requiredAccount);
  const disc = anchorDiscriminator(params.instructionName);

  try {
    let tx = null;
    for (let attempt = 0; attempt < 4 && !tx; attempt++) {
      tx = await connection.getTransaction(params.signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (!tx) await new Promise((r) => setTimeout(r, 1000));
    }
    if (!tx) return { ok: false, error: "İmza zincirde bulunamadı (henüz onaylanmamış olabilir)." };
    if (tx.meta?.err) return { ok: false, error: "Zincirdeki işlem başarısız olmuş." };

    const message = tx.transaction.message;
    const keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
    const numSigners = message.header.numRequiredSignatures;
    const ownerSigned = message.staticAccountKeys.slice(0, numSigners).some((k) => k.equals(owner));
    if (!ownerSigned) return { ok: false, error: "İşlem vault sahibi tarafından imzalanmamış." };

    const match = message.compiledInstructions.some((ix) => {
      if (!keys.get(ix.programIdIndex)?.equals(programId)) return false;
      const data = Buffer.from(ix.data);
      if (data.length < 8 || !data.subarray(0, 8).equals(disc)) return false;
      return ix.accountKeyIndexes.some((i) => keys.get(i)?.equals(required));
    });
    if (!match) {
      return { ok: false, error: `İmza beklenen '${params.instructionName}' talimatını içermiyor.` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "İmza doğrulanamadı." };
  }
}

/** Shortens Anchor/RPC errors to something readable in a toast. */
export function summarizeChainError(error?: string): string {
  if (!error) return "Zincir işlemi gerçekleşmedi.";
  if (/Attempt to debit an account but found no record of a prior credit|insufficient funds for fee/i.test(error)) {
    return "İşlem ücreti için cüzdanda SOL yok (agent/owner bakiyesini doldurun)";
  }
  if (/fetch failed|ECONNREFUSED|failed to get recent blockhash|Network request failed/i.test(error)) {
    return "Solana RPC'ye ulaşılamadı";
  }
  const anchorMatch = error.match(/Error Code: (\w+)\. Error Number: \d+\. Error Message: ([^.]+)/);
  if (anchorMatch) return `${anchorMatch[1]}: ${anchorMatch[2]}`;
  const known = error.match(
    /(DestinationNotAllowed|DestinationAlreadyAllowed|AllowListFull|ExceedsTxLimit|ExceedsDailyLimit|AgentFrozen|InsufficientVaultFunds|ReasonTooLong|TxNotPending|TxNotExpired|TxExpired|TreasuryRentViolation|DepositBelowRentMinimum|AccountNotInitialized|UnauthorizedOwner|UnauthorizedAgent|insufficient funds for rent|custom program error: 0x[0-9a-f]+)/i
  );
  if (known) return known[1];
  return error.length > 160 ? `${error.slice(0, 160)}…` : error;
}

export function deriveVaultPda(owner: PublicKey, programId = getProgramId()): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.toBuffer()], programId)[0];
}

export function deriveTreasuryPda(vaultPda: PublicKey, programId = getProgramId()): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("treasury"), vaultPda.toBuffer()], programId)[0];
}

export function derivePendingTxPda(
  vaultPda: PublicKey,
  nonce: number,
  programId = getProgramId()
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("pending"), vaultPda.toBuffer(), encodeU64(BigInt(nonce))],
    programId
  )[0];
}

function anchorDiscriminator(instructionName: string): Buffer {
  return crypto.createHash("sha256").update(`global:${instructionName}`).digest().subarray(0, 8);
}

function encodeU64(value: bigint): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(value);
  return buf;
}

/**
 * The program caps `reason` at 64 *bytes* (MAX_REASON_LEN), not characters.
 * Turkish letters (ç, ğ, ı, ö, ş, ü) take 2 bytes in UTF-8, so cut by bytes
 * without splitting a character.
 */
export function truncateUtf8(text: string, maxBytes = 64): string {
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

function encodeString(text: string): Buffer {
  const strBuf = Buffer.from(truncateUtf8(text, 64), "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(strBuf.length);
  return Buffer.concat([lenBuf, strBuf]);
}

function solToLamports(sol: number): bigint {
  return BigInt(Math.max(1, Math.round(sol * LAMPORTS_PER_SOL)));
}

const signerMeta = (pubkey: PublicKey, isWritable = false): AccountMeta => ({
  pubkey,
  isSigner: true,
  isWritable,
});
const accountMeta = (pubkey: PublicKey, isWritable = false): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
});
const SYSTEM = accountMeta(SystemProgram.programId);

/** Sends one program instruction signed by `signer` and turns any throw into `{ ok: false }`. */
async function sendProgramIx(
  signer: Keypair,
  keys: AccountMeta[],
  data: Buffer
): Promise<ChainResult> {
  if (!isProgramConfigured()) return { ok: false };
  try {
    const ix = new TransactionInstruction({ programId: getProgramId(), keys, data });
    const signature = await sendAndConfirmTransaction(
      getConnection(),
      new Transaction().add(ix),
      [signer],
      { commitment: "confirmed" }
    );
    return { ok: true, signature };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The agent key plus the PDAs of `owner`'s vault. */
function vaultAccounts(owner: string) {
  const ownerPubkey = new PublicKey(owner);
  const vaultPda = deriveVaultPda(ownerPubkey);
  return { agent: getAgentKeypair(), ownerPubkey, vaultPda, treasuryPda: deriveTreasuryPda(vaultPda) };
}

export interface OnChainVaultData {
  initialized: boolean;
  programDeployed: boolean;
  ownerBalanceSol: number;
  agentBalanceSol: number;
  treasuryBalanceSol: number;
  txLimitSol?: number;
  dailyLimitSol?: number;
  spentTodaySol?: number;
  isFrozen?: boolean;
  txNonce?: number;
  allowedDestinations?: string[];
  /** RPC unreachable: the values above are placeholders, not chain state */
  rpcError?: boolean;
}

// VaultConfig layout after the 8-byte discriminator:
// 8 owner, 40 agent, 72 tx_limit, 80 daily_limit, 88 spent_today, 96 last_reset_ts,
// 104 is_frozen, 105 tx_nonce, 113 bump, 114 treasury_bump, 115 allowed_destinations (u32 len + 32-byte keys)
const ALLOW_LIST_OFFSET = 115;

export async function fetchOnChainVaultData(owner: string): Promise<OnChainVaultData> {
  const connection = getConnection();
  const { agent, ownerPubkey, vaultPda, treasuryPda } = vaultAccounts(owner);
  const programId = getProgramId();

  try {
    const [programInfo, vaultInfo, ownerLamports, agentLamports, treasuryLamports] =
      await Promise.all([
        isProgramConfigured() ? connection.getAccountInfo(programId) : Promise.resolve(null),
        isProgramConfigured() ? connection.getAccountInfo(vaultPda) : Promise.resolve(null),
        connection.getBalance(ownerPubkey).catch(() => 0),
        connection.getBalance(agent.publicKey).catch(() => 0),
        connection.getBalance(treasuryPda).catch(() => 0),
      ]);

    const balances = {
      programDeployed: Boolean(programInfo?.executable),
      ownerBalanceSol: ownerLamports / LAMPORTS_PER_SOL,
      agentBalanceSol: agentLamports / LAMPORTS_PER_SOL,
      treasuryBalanceSol: treasuryLamports / LAMPORTS_PER_SOL,
    };
    if (!vaultInfo || vaultInfo.data.length < ALLOW_LIST_OFFSET + 4) {
      return { initialized: false, ...balances };
    }

    const data = vaultInfo.data;
    const count = Math.min(data.readUInt32LE(ALLOW_LIST_OFFSET), MAX_ALLOWED_DESTINATIONS);
    const allowedDestinations: string[] = [];
    for (let i = 0; i < count; i++) {
      const start = ALLOW_LIST_OFFSET + 4 + i * 32;
      allowedDestinations.push(new PublicKey(data.subarray(start, start + 32)).toBase58());
    }

    return {
      initialized: true,
      ...balances,
      txLimitSol: Number(data.readBigUInt64LE(72)) / LAMPORTS_PER_SOL,
      dailyLimitSol: Number(data.readBigUInt64LE(80)) / LAMPORTS_PER_SOL,
      spentTodaySol: Number(data.readBigUInt64LE(88)) / LAMPORTS_PER_SOL,
      isFrozen: data.readUInt8(104) === 1,
      txNonce: Number(data.readBigUInt64LE(105)),
      allowedDestinations,
    };
  } catch {
    return {
      initialized: false,
      programDeployed: false,
      ownerBalanceSol: 0,
      agentBalanceSol: 0,
      treasuryBalanceSol: 0,
      rpcError: true,
    };
  }
}

export function tryOnChainAgentExecute(
  destinationAddress: string,
  amountSol: number,
  reason: string,
  owner: string
): Promise<ChainResult> {
  const { agent, vaultPda, treasuryPda } = vaultAccounts(owner);
  return sendProgramIx(
    agent,
    [
      signerMeta(agent.publicKey),
      accountMeta(vaultPda, true),
      accountMeta(treasuryPda, true),
      accountMeta(new PublicKey(destinationAddress), true),
      SYSTEM,
    ],
    Buffer.concat([
      anchorDiscriminator("agent_execute_transfer"),
      encodeU64(solToLamports(amountSol)),
      encodeString(reason),
    ])
  );
}

export async function tryOnChainAgentRequest(
  destinationAddress: string,
  amountSol: number,
  riskScore: number,
  reason: string,
  nonce: number,
  owner: string
): Promise<ChainResult & { pendingPda?: string }> {
  const { agent, vaultPda } = vaultAccounts(owner);
  const pendingPda = derivePendingTxPda(vaultPda, nonce);
  const res = await sendProgramIx(
    agent,
    [
      signerMeta(agent.publicKey, true),
      accountMeta(vaultPda, true),
      accountMeta(new PublicKey(destinationAddress)),
      accountMeta(pendingPda, true),
      SYSTEM,
    ],
    Buffer.concat([
      anchorDiscriminator("agent_request_transfer"),
      encodeU64(solToLamports(amountSol)),
      Buffer.from([Math.min(100, Math.max(0, Math.round(riskScore)))]),
      encodeString(reason),
    ])
  );
  return res.ok ? { ...res, pendingPda: pendingPda.toBase58() } : res;
}

/**
 * Closes an expired PendingTx so the agent gets its rent back. Permissionless on-chain;
 * the agent key signs and pays the fee.
 */
export function tryOnChainExpirePending(nonce: number, owner: string): Promise<ChainResult> {
  const { agent, vaultPda } = vaultAccounts(owner);
  return sendProgramIx(
    agent,
    [
      signerMeta(agent.publicKey, true),
      accountMeta(vaultPda),
      accountMeta(derivePendingTxPda(vaultPda, nonce), true),
      accountMeta(agent.publicKey, true),
    ],
    anchorDiscriminator("expire_pending_tx")
  );
}

export async function requestTestnetAirdrop(targetAddress: string): Promise<{
  ok: boolean;
  signature?: string;
  ownerAddress: string;
  error?: string;
}> {
  const connection = getConnection();
  const target = new PublicKey(targetAddress);
  try {
    const sig = await connection.requestAirdrop(target, 2 * LAMPORTS_PER_SOL);
    await connection.confirmTransaction(sig, "confirmed");
    return { ok: true, signature: sig, ownerAddress: target.toBase58() };
  } catch (err) {
    return {
      ok: false,
      ownerAddress: target.toBase58(),
      error:
        err instanceof Error
          ? err.message
          : "Testnet faucet sınırı; https://faucet.solana.com üzerinden testnet SOL alabilirsiniz.",
    };
  }
}
