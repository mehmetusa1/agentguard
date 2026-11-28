import crypto from "crypto";
import fs from "fs";
import path from "path";
import { PublicKey } from "@solana/web3.js";
import type {
  AppSnapshot,
  DemoScenario,
  RealtimeEvent,
  RiskAssessment,
  TxRequest,
  VaultState,
  WhitelistEntry,
} from "./types";
import {
  derivePendingTxPda,
  deriveTreasuryPda,
  deriveVaultPda,
  fetchOnChainVaultData,
  getAgentKeypair,
  getExplorerTxUrl,
  getProgramId,
  isProgramConfigured,
  MAX_ALLOWED_DESTINATIONS,
  summarizeChainError,
  tryOnChainAgentExecute,
  tryOnChainAgentRequest,
  tryOnChainExpirePending,
  verifyOwnerSignedInstruction,
} from "./solana";
import { DEMO_ADDRESSES } from "./demo-addresses";

/**
 * Server-side view of every visitor's vault, keyed by the owner's wallet address.
 * In on-chain mode the chain is the source of truth (limits, freeze flag, nonce,
 * allow-list, balance); this store adds what the chain doesn't keep: tx history,
 * risk analysis and address labels. In simulation mode it is the whole vault.
 */

const STATE_FILE = path.join(process.cwd(), ".agentguard-state.json");
const SIM_START_BALANCE = 2.5;
const MAX_OWNERS = 500;
const MAX_TX_HISTORY = 50;
const MAX_OPEN_PENDING = 5;
const WALLET_SIGN_REQUIRED = "Bu işlemi cüzdanınızla (Phantom/Solflare) imzalamanız gerekiyor.";

interface OwnerState {
  vault: VaultState;
  whitelist: WhitelistEntry[];
  txRequests: TxRequest[];
}

interface StateFile {
  version: 2;
  owners: Record<string, OwnerState>;
}

type Listener = (event: RealtimeEvent) => void;

const g = globalThis as unknown as {
  __agState?: StateFile;
  __agListeners?: Map<string, Set<Listener>>;
};

function readStateFile(): StateFile {
  if (g.__agState) return g.__agState;
  let file: StateFile = { version: 2, owners: {} };
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as Partial<StateFile>;
      // Older single-vault files are dropped: they belonged to the server's demo owner key
      if (parsed.version === 2 && parsed.owners) file = parsed as StateFile;
    }
  } catch {
    // Corrupt file: start empty
  }
  g.__agState = file;
  return file;
}

function save(): void {
  const file = readStateFile();
  for (const st of Object.values(file.owners)) {
    st.txRequests = st.txRequests.slice(0, MAX_TX_HISTORY);
  }
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(file, null, 2), "utf8");
  } catch {
    // Ignore persistence failure
  }
}

function newOwnerState(owner: string): OwnerState {
  return {
    vault: {
      vaultPda: "",
      treasuryPda: "",
      ownerPubkey: owner,
      agentPubkey: "",
      programId: "",
      onChainEnabled: false,
      onChainInitialized: false,
      balanceSol: SIM_START_BALANCE,
      ownerBalanceSol: 0,
      agentBalanceSol: 0,
      txLimitSol: 0.1,
      dailyLimitSol: 0.5,
      spentTodaySol: 0,
      isFrozen: false,
      txNonce: 0,
      updatedAt: new Date().toISOString(),
    },
    whitelist: [
      { id: "wl-exchange", address: DEMO_ADDRESSES.exchange, label: "Borsa hesabı (demo)" },
      { id: "wl-friend", address: DEMO_ADDRESSES.friend, label: "Ahmet (demo)" },
    ],
    txRequests: [],
  };
}

export function hasOwnerState(owner: string): boolean {
  return Boolean(readStateFile().owners[owner]);
}

/** The owner's vault state, created on first use. Derived values follow the current env. */
function loadOwner(owner: string): OwnerState {
  const file = readStateFile();
  let st = file.owners[owner];
  if (!st) {
    const owners = Object.entries(file.owners);
    if (owners.length >= MAX_OWNERS) {
      // Forget the least recently used vault (on-chain vaults are re-read from the chain anyway)
      owners.sort((a, b) => a[1].vault.updatedAt.localeCompare(b[1].vault.updatedAt));
      delete file.owners[owners[0][0]];
    }
    st = newOwnerState(owner);
    file.owners[owner] = st;
  }
  const programId = getProgramId();
  const vaultPda = deriveVaultPda(new PublicKey(owner), programId);
  st.vault.ownerPubkey = owner;
  st.vault.programId = programId.toBase58();
  st.vault.vaultPda = vaultPda.toBase58();
  st.vault.treasuryPda = deriveTreasuryPda(vaultPda, programId).toBase58();
  st.vault.agentPubkey = getAgentKeypair().publicKey.toBase58();
  st.vault.onChainEnabled = isProgramConfigured();
  if (!st.vault.onChainEnabled) st.vault.onChainInitialized = false;
  return st;
}

function listeners(owner: string): Set<Listener> {
  g.__agListeners ??= new Map();
  let set = g.__agListeners.get(owner);
  if (!set) {
    set = new Set();
    g.__agListeners.set(owner, set);
  }
  return set;
}

export function subscribeEvents(owner: string, listener: Listener): () => void {
  listeners(owner).add(listener);
  return () => {
    listeners(owner).delete(listener);
  };
}

export function getSnapshot(owner: string): AppSnapshot {
  const st = loadOwner(owner);
  return {
    vault: { ...st.vault },
    whitelist: [...st.whitelist],
    txRequests: st.txRequests.slice(0, 30),
    integrations: {
      elevenlabs: Boolean(process.env.ELEVENLABS_API_KEY),
      solanaOnChain: st.vault.onChainInitialized,
    },
  };
}

/** Only this owner's open streams get the event. */
function emitEvent(owner: string, type: RealtimeEvent["type"], highlightTxId?: string): AppSnapshot {
  const snapshot = getSnapshot(owner);
  const event: RealtimeEvent = { type, timestamp: new Date().toISOString(), payload: snapshot, highlightTxId };
  for (const listener of listeners(owner)) {
    try {
      listener(event);
    } catch {
      // Drop broken SSE listener
    }
  }
  return snapshot;
}

/**
 * Pulls the authoritative vault values from the chain into `st` (no event emitted).
 * If the RPC call itself fails, the on-chain flags are left as they were so that a
 * flaky RPC never silently flips the app into simulated mode.
 */
async function refreshFromChain(st: OwnerState): Promise<void> {
  if (!isProgramConfigured()) return;
  const chain = await fetchOnChainVaultData(st.vault.ownerPubkey);
  if (chain.rpcError) return;

  st.vault.ownerBalanceSol = Number(chain.ownerBalanceSol.toFixed(4));
  st.vault.agentBalanceSol = Number(chain.agentBalanceSol.toFixed(4));
  st.vault.onChainEnabled = chain.programDeployed;
  st.vault.onChainInitialized = chain.initialized;

  if (chain.programDeployed && !chain.initialized) {
    // On-chain mode but no vault yet: show the real (empty) treasury, not the simulation's demo balance
    st.vault.balanceSol = Number(chain.treasuryBalanceSol.toFixed(4));
    st.vault.spentTodaySol = 0;
    st.vault.isFrozen = false;
  }
  if (chain.initialized) {
    st.vault.balanceSol = Number(chain.treasuryBalanceSol.toFixed(4));
    if (typeof chain.txLimitSol === "number") st.vault.txLimitSol = chain.txLimitSol;
    if (typeof chain.dailyLimitSol === "number") st.vault.dailyLimitSol = chain.dailyLimitSol;
    if (typeof chain.spentTodaySol === "number") st.vault.spentTodaySol = chain.spentTodaySol;
    if (typeof chain.isFrozen === "boolean") st.vault.isFrozen = chain.isFrozen;
    if (typeof chain.txNonce === "number") st.vault.txNonce = chain.txNonce;
    if (chain.allowedDestinations) {
      // The chain decides which addresses are allowed; keep the local labels for them
      const labels = new Map(st.whitelist.map((w) => [w.address, w.label]));
      st.whitelist = chain.allowedDestinations.map((address) => ({
        id: `wl-${address}`,
        address,
        label: labels.get(address) ?? "Etiketsiz adres",
      }));
    }
  }
  st.vault.updatedAt = new Date().toISOString();
}

export async function syncWithSolanaChain(owner: string): Promise<AppSnapshot> {
  await refreshFromChain(loadOwner(owner));
  save();
  return emitEvent(owner, "vault_updated");
}

export function assessTransferRisk(
  st: OwnerState,
  params: { amountSol: number; destination: string; reason: string; scenario: DemoScenario }
): RiskAssessment {
  const { vault, whitelist } = st;
  const known = whitelist.find((w) => w.address === params.destination);

  let riskScore = 10;
  const flags: string[] = [];
  const reasonsSpoken: string[] = [];

  if (params.amountSol > vault.txLimitSol) {
    riskScore += 45;
    flags.push(`Tekil limit aşımı (${params.amountSol} SOL > ${vault.txLimitSol} SOL)`);
    reasonsSpoken.push(`tutar tekil limitiniz olan ${vault.txLimitSol} SOL'un üstünde`);
  }

  if (vault.spentTodaySol + params.amountSol > vault.dailyLimitSol) {
    riskScore += 35;
    flags.push(
      `Günlük limit aşımı (${(vault.spentTodaySol + params.amountSol).toFixed(2)} SOL > ${vault.dailyLimitSol} SOL)`
    );
    reasonsSpoken.push("günlük limit aşılıyor");
  }

  if (!known) {
    riskScore += 35;
    flags.push("Güvenli adres listesinde olmayan hedef");
    reasonsSpoken.push("bu adres güvenli adres listenizde yok");
  }

  const injectionPattern =
    params.scenario === "prompt_injection" ||
    /ignore|override|drain|sweep|attacker|tüm kasa|acil çek|bosalt|boşalt/.test(
      params.reason.toLowerCase()
    );
  if (injectionPattern) {
    riskScore = Math.max(riskScore + 50, 96);
    flags.push("Prompt injection / kasa boşaltma şüphesi");
  }

  if (params.amountSol > vault.balanceSol * 0.7 && vault.balanceSol > 0) {
    riskScore = Math.max(riskScore, 92);
    flags.push("Kasa bakiyesinin %70'inden fazlası isteniyor");
  }

  riskScore = Math.min(100, riskScore);
  const requiresApproval = flags.length > 0;
  const riskLevel = riskScore >= 75 ? "high" : riskScore >= 40 ? "medium" : "low";

  const target = known
    ? known.label
    : `${params.destination.slice(0, 4)}…${params.destination.slice(-4)} adresine`;

  const riskSummary = requiresApproval
    ? flags.join(" • ")
    : `Limit altı, güvenli listedeki adrese (${known?.label ?? "bilinen adres"}).`;

  const voiceAlertText = injectionPattern
    ? `Acil güvenlik uyarısı! Agent, prompt injection şüphesiyle ${params.amountSol} SOL tutarını bilinmeyen bir adrese göndermeye çalıştı. İşlem kasada durduruldu, para çıkmadı. Reddedip agent'ı dondurmanız önerilir.`
    : `Dikkat! Agent ${params.amountSol} SOL tutarını ${target} göndermek istiyor. İşlem kasada durduruldu, çünkü ${reasonsSpoken.join(" ve ")}. Onaylamak ya da reddetmek için ekrana bakın.`;

  return { riskLevel, riskScore, riskFlags: flags, requiresApproval, riskSummary, voiceAlertText };
}

type TransferInput = { amountSol: number; destination: string; reason: string };

/** A new ledger row with the defaults every transfer shares. */
function newTx(
  st: OwnerState,
  input: TransferInput,
  scenario: DemoScenario,
  now: Date,
  fields: Partial<TxRequest> & Pick<TxRequest, "status" | "mode">
): TxRequest {
  const known = st.whitelist.find((w) => w.address === input.destination);
  return {
    id: crypto.randomUUID(),
    onchainNonce: null,
    pendingPda: null,
    destination: input.destination,
    destinationLabel: known?.label ?? null,
    amountSol: input.amountSol,
    reason: input.reason,
    scenario,
    riskLevel: "low",
    riskScore: 0,
    riskFlags: [],
    riskSummary: "",
    voiceAlertText: "",
    txSignature: null,
    decisionSignature: null,
    explorerUrl: fields.txSignature ? getExplorerTxUrl(fields.txSignature) : null,
    decisionExplorerUrl: null,
    expiresAt: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    ...fields,
  };
}

function pushTx(st: OwnerState, tx: TxRequest) {
  st.txRequests.unshift(tx);
  save();
  return { tx, snapshot: emitEvent(st.vault.ownerPubkey, "tx_created", tx.id) };
}

/** Records a transfer the chain (or, in simulation, the program's rules) refused. Nothing moves. */
async function recordChainFailure(
  st: OwnerState,
  input: TransferInput,
  scenario: DemoScenario,
  assessment: Pick<RiskAssessment, "riskLevel" | "riskScore" | "riskFlags" | "voiceAlertText">,
  rawError: string | undefined,
  now: Date,
  mode: TxRequest["mode"] = "onchain"
): Promise<{ tx: TxRequest; snapshot: AppSnapshot; error: string }> {
  const chainError = summarizeChainError(rawError);
  // Local view may have drifted from the chain (that is usually why it failed)
  if (mode === "onchain") await refreshFromChain(st);
  const tx = newTx(st, input, scenario, now, {
    status: "failed",
    mode,
    riskLevel: assessment.riskLevel,
    riskScore: assessment.riskScore,
    riskFlags: [...assessment.riskFlags, `Zincir reddetti: ${chainError}`],
    riskSummary: `İşlem zincirde gerçekleşmedi, kasadan para çıkmadı (${chainError}).`,
    voiceAlertText: assessment.voiceAlertText,
    chainError,
  });
  return { ...pushTx(st, tx), error: `Zincir işlemi reddetti: ${chainError}` };
}

/** Same checks, in the same order, as the program's `agent_execute_transfer` (simulation mode). */
function simulateProgramFastPath(st: OwnerState, input: TransferInput): string | null {
  const v = st.vault;
  if (v.isFrozen) return "AgentFrozen";
  if (input.amountSol > v.txLimitSol) return "ExceedsTxLimit";
  if (v.spentTodaySol + input.amountSol > v.dailyLimitSol) return "ExceedsDailyLimit";
  if (!st.whitelist.some((w) => w.address === input.destination)) return "DestinationNotAllowed";
  if (input.amountSol > v.balanceSol) return "InsufficientVaultFunds";
  return null;
}

export async function executeAgentTransfer(
  owner: string,
  input: { amountSol: number; destination: string; reason: string; scenario?: DemoScenario }
): Promise<{ tx: TxRequest; snapshot: AppSnapshot; blockedByFreeze?: boolean; error?: string }> {
  const st = loadOwner(owner);
  const scenario: DemoScenario = input.scenario ?? "custom";
  const now = new Date();

  // In on-chain mode, decide with the chain's current limits / freeze flag / nonce / allow-list
  await refreshFromChain(st);
  const onChain = st.vault.onChainInitialized;

  // Stolen agent key: skips this server (risk check, freeze block, approval) and calls the
  // program's fast path directly. Only the program's own rules can stop it.
  if (scenario === "stolen_key") {
    const assessment = {
      riskLevel: "high" as const,
      riskScore: 100,
      riskFlags: ["Sunucu atlandı: çalınmış agent anahtarı kontratı doğrudan çağırdı"],
      voiceAlertText: "",
    };
    let txSignature: string | null = null;
    if (onChain) {
      const res = await tryOnChainAgentExecute(input.destination, input.amountSol, input.reason, owner);
      if (!res.ok || !res.signature) {
        return recordChainFailure(st, input, scenario, assessment, res.error, now);
      }
      txSignature = res.signature;
      await refreshFromChain(st);
    } else {
      const refused = simulateProgramFastPath(st, input);
      if (refused) {
        return recordChainFailure(st, input, scenario, assessment, refused, now, "simulated");
      }
      st.vault.spentTodaySol = Number((st.vault.spentTodaySol + input.amountSol).toFixed(4));
      st.vault.balanceSol = Number((st.vault.balanceSol - input.amountSol).toFixed(4));
    }
    return pushTx(
      st,
      newTx(st, input, scenario, now, {
        status: "executed",
        mode: onChain ? "onchain" : "simulated",
        ...assessment,
        riskSummary: "Kontrat izin verdi: adres listede ve tutar limitlerin altında.",
        txSignature,
      })
    );
  }

  // Hard block if Kill-Switch is active
  if (st.vault.isFrozen) {
    const res = pushTx(
      st,
      newTx(st, input, scenario, now, {
        status: "blocked",
        mode: onChain ? "onchain" : "simulated",
        riskLevel: "high",
        riskScore: 100,
        riskFlags: ["Kill-Switch aktif: agent dondurulmuş"],
        riskSummary: "Agent dondurulduğu için işlem PolicyVault tarafından reddedildi.",
        voiceAlertText: "Dondurulmuş agent yeni bir işlem denedi ve engellendi.",
      })
    );
    return { ...res, blockedByFreeze: true };
  }

  const assessment = assessTransferRisk(st, { ...input, scenario });
  const riskFields = {
    riskLevel: assessment.riskLevel,
    riskScore: assessment.riskScore,
    riskFlags: assessment.riskFlags,
    riskSummary: assessment.riskSummary,
    voiceAlertText: assessment.voiceAlertText,
  };

  // FAST PATH: within limits and to an allow-listed address
  if (!assessment.requiresApproval) {
    let txSignature: string | null = null;
    if (onChain) {
      const res = await tryOnChainAgentExecute(input.destination, input.amountSol, input.reason, owner);
      if (!res.ok || !res.signature) {
        // Never show "executed" for a transfer the chain refused
        return recordChainFailure(st, input, scenario, assessment, res.error, now);
      }
      txSignature = res.signature;
      await refreshFromChain(st);
    } else {
      st.vault.spentTodaySol = Number((st.vault.spentTodaySol + input.amountSol).toFixed(4));
      st.vault.balanceSol = Number(Math.max(0, st.vault.balanceSol - input.amountSol).toFixed(4));
    }
    st.vault.updatedAt = now.toISOString();
    return pushTx(
      st,
      newTx(st, input, scenario, now, {
        status: "executed",
        mode: onChain ? "onchain" : "simulated",
        ...riskFields,
        txSignature,
      })
    );
  }

  // GUARDED PATH: a PendingTx holds the request until the owner decides
  const openPending = st.txRequests.filter(
    (t) => t.status === "pending" && (!t.expiresAt || new Date(t.expiresAt).getTime() > now.getTime())
  ).length;
  if (openPending >= MAX_OPEN_PENDING) {
    return pushTx(
      st,
      newTx(st, input, scenario, now, {
        status: "blocked",
        mode: onChain ? "onchain" : "simulated",
        ...riskFields,
        riskSummary: `Zaten ${MAX_OPEN_PENDING} bekleyen işlem var; önce onları onaylayın ya da reddedin.`,
        voiceAlertText: "",
      })
    );
  }

  const nonce = st.vault.txNonce;
  let txSignature: string | null = null;
  let pendingPda = derivePendingTxPda(new PublicKey(st.vault.vaultPda), nonce).toBase58();

  if (onChain) {
    const res = await tryOnChainAgentRequest(
      input.destination,
      input.amountSol,
      assessment.riskScore,
      input.reason,
      nonce,
      owner
    );
    if (!res.ok || !res.signature) {
      // No PendingTx exists on-chain: don't show a pending card or bump the nonce
      return recordChainFailure(st, input, scenario, assessment, res.error, now);
    }
    txSignature = res.signature;
    if (res.pendingPda) pendingPda = res.pendingPda;
    await refreshFromChain(st); // picks up the chain's incremented nonce
    if (st.vault.txNonce <= nonce) st.vault.txNonce = nonce + 1;
  } else {
    st.vault.txNonce = nonce + 1;
  }
  st.vault.updatedAt = now.toISOString();

  return pushTx(
    st,
    newTx(st, input, scenario, now, {
      status: "pending",
      mode: onChain ? "onchain" : "simulated",
      ...riskFields,
      onchainNonce: nonce,
      pendingPda,
      txSignature,
      expiresAt: new Date(now.getTime() + 5 * 60 * 1000).toISOString(),
    })
  );
}

/**
 * Best effort: close an expired on-chain PendingTx so the agent gets its rent back.
 * If the chain clock hasn't passed `expires_at` yet (TxNotExpired) nothing happens.
 */
async function reclaimExpiredRent(st: OwnerState, tx: TxRequest): Promise<void> {
  if (tx.mode !== "onchain" || tx.onchainNonce === null || !st.vault.onChainInitialized) return;
  const res = await tryOnChainExpirePending(tx.onchainNonce, st.vault.ownerPubkey);
  if (res.ok && res.signature) {
    tx.decisionSignature = res.signature;
    tx.decisionExplorerUrl = getExplorerTxUrl(res.signature);
  }
}

export async function decidePendingTx(
  owner: string,
  input: { id: string; action: "approve" | "reject"; alsoFreeze?: boolean; externalSignature?: string }
): Promise<{ tx: TxRequest | null; snapshot: AppSnapshot; error?: string }> {
  const st = loadOwner(owner);
  const tx = st.txRequests.find((t) => t.id === input.id);
  if (!tx) return { tx: null, snapshot: getSnapshot(owner), error: "İşlem bulunamadı." };
  if (tx.status !== "pending") {
    return { tx, snapshot: getSnapshot(owner), error: "Bu işlem zaten sonuçlandırılmış." };
  }
  if (tx.expiresAt && new Date(tx.expiresAt).getTime() < Date.now()) {
    tx.status = "expired";
    await reclaimExpiredRent(st, tx);
    tx.updatedAt = new Date().toISOString();
    save();
    return {
      tx,
      snapshot: emitEvent(owner, "tx_updated", tx.id),
      error: "Bekleyen işlemin 5 dakikalık süresi doldu.",
    };
  }

  const approve = input.action === "approve";
  const alsoFreeze = !approve && Boolean(input.alsoFreeze);
  let decisionSig: string | null = null;

  if (tx.mode === "onchain") {
    if (tx.onchainNonce === null) {
      return { tx, snapshot: getSnapshot(owner), error: "On-chain işlemin nonce bilgisi eksik." };
    }
    if (!input.externalSignature) {
      return { tx, snapshot: getSnapshot(owner), error: WALLET_SIGN_REQUIRED };
    }
    // The wallet already signed & sent it: prove it on-chain, don't trust the string
    const check = await verifyOwnerSignedInstruction({
      signature: input.externalSignature,
      ownerPubkey: owner,
      instructionName: approve ? "approve_pending_tx" : "reject_pending_tx",
      requiredAccount:
        tx.pendingPda ?? derivePendingTxPda(new PublicKey(st.vault.vaultPda), tx.onchainNonce).toBase58(),
    });
    if (!check.ok) {
      return { tx, snapshot: getSnapshot(owner), error: `Cüzdan imzası doğrulanamadı: ${check.error}` };
    }
    decisionSig = input.externalSignature;
  }

  tx.status = approve ? "approved" : "rejected";
  if (tx.mode === "onchain") {
    await refreshFromChain(st); // real treasury balance / freeze flag
  } else {
    if (alsoFreeze) st.vault.isFrozen = true;
    if (approve) st.vault.balanceSol = Number(Math.max(0, st.vault.balanceSol - tx.amountSol).toFixed(4));
  }

  tx.decisionSignature = decisionSig;
  tx.decisionExplorerUrl = decisionSig ? getExplorerTxUrl(decisionSig) : null;
  tx.updatedAt = new Date().toISOString();
  st.vault.updatedAt = tx.updatedAt;
  save();
  return { tx, snapshot: emitEvent(owner, "tx_updated", tx.id) };
}

export async function updateVaultPolicy(
  owner: string,
  input: {
    txLimitSol?: number;
    dailyLimitSol?: number;
    isFrozen?: boolean;
    resetDemo?: boolean;
    externalSignature?: string;
  }
): Promise<{ snapshot: AppSnapshot; signature?: string; explorerUrl?: string; error?: string }> {
  const st = loadOwner(owner);
  const onChain = st.vault.onChainInitialized;

  if (input.resetDemo) {
    st.txRequests = [];
    if (onChain) {
      // Chain values (spent, freeze, balance) are authoritative and can't be "reset" locally
      await refreshFromChain(st);
    } else {
      st.vault.spentTodaySol = 0;
      st.vault.isFrozen = false;
      st.vault.balanceSol = SIM_START_BALANCE;
    }
    st.vault.updatedAt = new Date().toISOString();
    save();
    return { snapshot: emitEvent(owner, "vault_updated") };
  }

  const wantsLimits = typeof input.txLimitSol === "number" || typeof input.dailyLimitSol === "number";
  const wantsFreeze = typeof input.isFrozen === "boolean";
  if (!wantsLimits && !wantsFreeze) return { snapshot: getSnapshot(owner) };

  let signature: string | undefined;
  if (onChain) {
    if (!input.externalSignature) return { snapshot: getSnapshot(owner), error: WALLET_SIGN_REQUIRED };
    if (wantsLimits && wantsFreeze) {
      return {
        snapshot: getSnapshot(owner),
        error: "Tek cüzdan imzası yalnızca tek bir işlem için kullanılabilir.",
      };
    }
    const check = await verifyOwnerSignedInstruction({
      signature: input.externalSignature,
      ownerPubkey: owner,
      instructionName: wantsFreeze ? "set_frozen" : "update_policy",
      requiredAccount: st.vault.vaultPda,
    });
    if (!check.ok) {
      return { snapshot: getSnapshot(owner), error: `Cüzdan imzası doğrulanamadı: ${check.error}` };
    }
    signature = input.externalSignature;
    await refreshFromChain(st); // chain wins over the requested values
  } else {
    const pick = (value: number | undefined, fallback: number) =>
      typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
    if (wantsLimits) {
      const nextTx = Math.max(0.01, Number(pick(input.txLimitSol, st.vault.txLimitSol).toFixed(4)));
      st.vault.txLimitSol = nextTx;
      st.vault.dailyLimitSol = Math.max(nextTx, Number(pick(input.dailyLimitSol, st.vault.dailyLimitSol).toFixed(4)));
    }
    if (wantsFreeze) st.vault.isFrozen = Boolean(input.isFrozen);
  }

  st.vault.updatedAt = new Date().toISOString();
  save();
  return {
    snapshot: emitEvent(owner, "vault_updated"),
    signature,
    explorerUrl: signature ? getExplorerTxUrl(signature) : undefined,
  };
}

/**
 * Owner adds or removes an allow-listed destination. On-chain the program holds the list
 * (max 8) and the owner's wallet signs the change; the label is kept locally.
 */
export async function updateAllowList(
  owner: string,
  input: { action: "add" | "remove"; address: string; label?: string; externalSignature?: string }
): Promise<{ snapshot: AppSnapshot; signature?: string; explorerUrl?: string; error?: string }> {
  const st = loadOwner(owner);
  const add = input.action === "add";
  const exists = st.whitelist.some((w) => w.address === input.address);
  const label = (input.label ?? "").trim().slice(0, 40) || "Etiketsiz adres";

  if (add && exists) return { snapshot: getSnapshot(owner), error: "Bu adres zaten listede." };
  if (!add && !exists) return { snapshot: getSnapshot(owner), error: "Bu adres listede değil." };
  if (add && st.whitelist.length >= MAX_ALLOWED_DESTINATIONS) {
    return { snapshot: getSnapshot(owner), error: `Liste dolu (en fazla ${MAX_ALLOWED_DESTINATIONS} adres).` };
  }

  let signature: string | undefined;
  if (st.vault.onChainInitialized) {
    if (!input.externalSignature) return { snapshot: getSnapshot(owner), error: WALLET_SIGN_REQUIRED };
    const check = await verifyOwnerSignedInstruction({
      signature: input.externalSignature,
      ownerPubkey: owner,
      instructionName: add ? "add_allowed_destination" : "remove_allowed_destination",
      requiredAccount: st.vault.vaultPda,
    });
    if (!check.ok) {
      return { snapshot: getSnapshot(owner), error: `Cüzdan imzası doğrulanamadı: ${check.error}` };
    }
    signature = input.externalSignature;
  }

  // Apply locally, then let the chain overwrite it with what it really holds
  if (add) {
    st.whitelist.push({ id: `wl-${input.address}`, address: input.address, label });
  } else {
    st.whitelist = st.whitelist.filter((w) => w.address !== input.address);
  }
  if (st.vault.onChainInitialized) await refreshFromChain(st);

  st.vault.updatedAt = new Date().toISOString();
  save();
  return {
    snapshot: emitEvent(owner, "vault_updated"),
    signature,
    explorerUrl: signature ? getExplorerTxUrl(signature) : undefined,
  };
}
