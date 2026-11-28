export type RiskLevel = "low" | "medium" | "high";

export type TxStatus =
  | "executed"
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "blocked"
  | "failed"; // the chain rejected the transaction; no funds moved

export type DemoScenario =
  | "normal"
  | "over_limit"
  | "unknown_address"
  | "prompt_injection"
  | "stolen_key" // agent key used directly on-chain, skipping the server's risk check
  | "custom";

/** An address on the vault allow-list. On-chain the list itself lives in VaultConfig; labels are local. */
export interface WhitelistEntry {
  id: string;
  address: string;
  label: string;
}

export interface VaultState {
  vaultPda: string;
  treasuryPda: string;
  ownerPubkey: string;
  agentPubkey: string;
  programId: string;
  onChainEnabled: boolean;
  onChainInitialized: boolean;
  balanceSol: number;
  ownerBalanceSol: number;
  agentBalanceSol: number;
  txLimitSol: number;
  dailyLimitSol: number;
  spentTodaySol: number;
  isFrozen: boolean;
  txNonce: number;
  updatedAt: string;
}

export interface TxRequest {
  id: string;
  onchainNonce: number | null;
  pendingPda: string | null;
  destination: string;
  destinationLabel: string | null;
  amountSol: number;
  reason: string;
  scenario: DemoScenario;
  riskLevel: RiskLevel;
  riskScore: number;
  riskFlags: string[];
  riskSummary: string;
  voiceAlertText: string;
  status: TxStatus;
  mode: "onchain" | "simulated";
  txSignature: string | null;
  decisionSignature: string | null;
  explorerUrl: string | null;
  decisionExplorerUrl: string | null;
  expiresAt: string | null;
  /** Error message from the chain when status is "failed" */
  chainError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RiskAssessment {
  riskLevel: RiskLevel;
  riskScore: number;
  riskFlags: string[];
  requiresApproval: boolean;
  riskSummary: string;
  voiceAlertText: string;
}

export interface AppSnapshot {
  vault: VaultState;
  whitelist: WhitelistEntry[];
  txRequests: TxRequest[];
  integrations: {
    elevenlabs: boolean;
    solanaOnChain: boolean;
  };
}

export interface RealtimeEvent {
  type: "snapshot" | "tx_created" | "tx_updated" | "vault_updated";
  timestamp: string;
  payload: AppSnapshot;
  highlightTxId?: string;
}
