"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  ListChecks,
  Lock,
  LogOut,
  Plus,
  Radio,
  Shield,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { AppSnapshot, TxRequest, WhitelistEntry } from "@/lib/types";

const MAX_ALLOWED = 8; // same cap as the program

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface GuardianPhoneProps {
  snapshot: AppSnapshot;
  connected: boolean;
  busy: boolean;
  speaking: boolean;
  ttsProvider: "elevenlabs" | "web-speech";
  soundEnabled: boolean;
  onToggleSound: () => void;
  activePendingTx: TxRequest | null;
  pendingCount: number;
  standalone?: boolean;
  onSpeakAlert: (text: string) => Promise<void>;
  onDecide: (id: string, action: "approve" | "reject", alsoFreeze?: boolean) => Promise<{ error?: string }>;
  onUpdatePolicy: (payload: {
    txLimitSol?: number;
    dailyLimitSol?: number;
    isFrozen?: boolean;
  }) => Promise<{ error?: string }>;
  onUpdateAllowList: (payload: {
    action: "add" | "remove";
    address: string;
    label?: string;
  }) => Promise<{ error?: string }>;
  onNotify: (tone: "success" | "warning" | "danger" | "info", title: string, detail?: string) => void;
  onSignOut: () => Promise<void>;
}

function shortAddr(addr: string) {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-6)}` : addr;
}

/** Addresses the agent may pay without asking. On-chain this list is enforced by the program. */
function AllowListPanel({
  entries,
  onChain,
  disabled,
  onUpdate,
  onNotify,
}: {
  entries: WhitelistEntry[];
  onChain: boolean;
  disabled: boolean;
  onUpdate: GuardianPhoneProps["onUpdateAllowList"];
  onNotify: GuardianPhoneProps["onNotify"];
}) {
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const full = entries.length >= MAX_ALLOWED;

  const run = async (payload: Parameters<typeof onUpdate>[0], okTitle: string) => {
    const res = await onUpdate(payload);
    if (res.error) {
      onNotify("danger", "Adres Listesi Güncellenemedi", res.error);
      return false;
    }
    onNotify("success", okTitle, onChain ? "Değişiklik zincire yazıldı." : "Simülasyon modunda kaydedildi.");
    return true;
  };

  return (
    <div className="border border-white/25 bg-white p-4 text-[#0042a6]">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider">
          <ListChecks className="h-3.5 w-3.5" />
          Güvenli Adresler ({entries.length}/{MAX_ALLOWED})
        </span>
        <span className="font-mono text-[10px] uppercase text-[#0042a6]/60">
          {onChain ? "Zincirde zorunlu" : "Simülasyon"}
        </span>
      </div>
      <p className="mt-1 text-xs text-[#00358a]/75">
        Agent yalnızca bu adreslere onaysız ödeme yapabilir. Diğer her adres sesli onaya düşer.
      </p>

      <ul className="mt-2.5 divide-y divide-[#0042a6]/10 border border-[#0042a6]/15">
        {entries.length === 0 && (
          <li className="px-2.5 py-2 text-xs text-[#00358a]/60">Liste boş: her ödeme onay ister.</li>
        )}
        {entries.map((w) => (
          <li key={w.address} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
            <div className="min-w-0">
              <p className="truncate text-xs font-bold">{w.label}</p>
              <p className="font-mono text-[10px] text-[#00358a]/60">{shortAddr(w.address)}</p>
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={() => void run({ action: "remove", address: w.address }, "Adres Listeden Çıkarıldı")}
              aria-label={`${w.label} adresini listeden çıkar`}
              className="shrink-0 border border-[#c81e1e]/40 p-1 text-[#c81e1e] transition hover:bg-[#c81e1e] hover:text-white disabled:opacity-40"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>

      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await run(
            { action: "add", address: address.trim(), label: label.trim() },
            "Adres Listeye Eklendi"
          );
          if (ok) {
            setAddress("");
            setLabel("");
          }
        }}
        className="mt-2.5 grid grid-cols-1 gap-2"
      >
        <input
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Solana adresi"
          aria-label="Eklenecek Solana adresi"
          className="w-full border border-[#0042a6]/30 bg-[#f5f6f8] px-2.5 py-1.5 font-mono text-[11px] text-[#0042a6]"
          required
        />
        <div className="flex gap-2">
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Etiket (ör. Borsa hesabım)"
            aria-label="Adres etiketi"
            maxLength={40}
            className="min-w-0 flex-1 border border-[#0042a6]/30 bg-[#f5f6f8] px-2.5 py-1.5 text-xs text-[#0042a6]"
          />
          <button
            type="submit"
            disabled={disabled || full || !address.trim()}
            className="inline-flex shrink-0 items-center gap-1 bg-[#0042a6] px-3 py-1.5 font-mono text-[11px] font-bold uppercase text-white transition hover:bg-[#00317d] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Ekle
          </button>
        </div>
      </form>
    </div>
  );
}

export function GuardianPhone({
  snapshot,
  connected,
  busy,
  speaking,
  ttsProvider,
  soundEnabled,
  onToggleSound,
  activePendingTx,
  pendingCount,
  standalone = false,
  onSpeakAlert,
  onDecide,
  onUpdatePolicy,
  onUpdateAllowList,
  onNotify,
  onSignOut,
}: GuardianPhoneProps) {
  const { vault } = snapshot;
  const ownerDisabled = busy;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [countdown, setCountdown] = useState("05:00");
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [txLimitInput, setTxLimitInput] = useState(String(vault.txLimitSol));
  const [dailyLimitInput, setDailyLimitInput] = useState(String(vault.dailyLimitSol));

  useEffect(() => {
    setTxLimitInput(String(vault.txLimitSol));
    setDailyLimitInput(String(vault.dailyLimitSol));
  }, [vault.txLimitSol, vault.dailyLimitSol]);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !standalone) return;

    if (activePendingTx && !dialog.open) {
      dialog.showModal();
    } else if (!activePendingTx && dialog.open) {
      dialog.close();
      dialog.returnValue = "";
    }
  }, [activePendingTx, standalone]);

  useEffect(() => {
    if (!activePendingTx?.expiresAt) {
      setCountdown("05:00");
      return;
    }
    const tick = () => {
      const diff = Math.max(
        0,
        Math.floor((new Date(activePendingTx.expiresAt!).getTime() - Date.now()) / 1000)
      );
      const mins = String(Math.floor(diff / 60)).padStart(2, "0");
      const secs = String(diff % 60).padStart(2, "0");
      setCountdown(`${mins}:${secs}`);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [activePendingTx]);

  const handleApprove = async (tx: TxRequest) => {
    const res = await onDecide(tx.id, "approve", false);
    if (res.error) {
      onNotify("danger", "Onay Hatası", res.error);
    } else {
      onNotify("success", "İşlem Onaylandı", `${tx.amountSol} SOL gönderildi.`);
    }
  };

  const handleRejectAndFreeze = async (tx: TxRequest, alsoFreeze: boolean) => {
    const res = await onDecide(tx.id, "reject", alsoFreeze);
    if (res.error) {
      onNotify("danger", "Reddetme Hatası", res.error);
    } else {
      onNotify(
        "danger",
        alsoFreeze ? "İşlem Reddedildi & Agent Donduruldu" : "İşlem Reddedildi",
        alsoFreeze
          ? "Kill-Switch devrede. Kasadan tek kuruş çıkmadı."
          : "Bekleyen işlem iptal edildi."
      );
    }
  };

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    setInstallPrompt(null);
  };

  const renderAlertCard = (tx: TxRequest, insideDialog = false) => (
    <div
      className={`border-2 border-[#c81e1e] bg-white p-5 text-[#111827] shadow-2xl ${
        insideDialog ? "w-full" : "alert-pulse"
      }`}
    >
      <div className="flex items-start justify-between gap-2 border-b border-red-200 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center bg-[#c81e1e] text-white">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div>
            {insideDialog ? (
              <h1
                id="guardian-alert-heading"
                className="text-sm font-extrabold tracking-tight text-[#991b1b]"
              >
                BANKA TİPİ 2FA GÜVENLİK UYARISI
              </h1>
            ) : (
              <h3 className="text-sm font-extrabold tracking-tight text-[#991b1b]">
                2FA GÜVENLİK UYARISI
              </h3>
            )}
            <p className="font-mono text-[11px] text-red-700">
              PARA KİLİTLİ • SÜRE: <strong>{countdown}</strong>
            </p>
          </div>
        </div>
        <span className="bg-[#c81e1e] px-2 py-1 font-mono text-[11px] font-bold text-white">
          RİSK {tx.riskScore}/100
        </span>
      </div>

      {/* Details */}
      <div className="mt-3.5 space-y-2 bg-[#fef2f2] p-3 text-xs">
        <div className="flex items-baseline justify-between">
          <span className="font-mono text-[10px] uppercase text-red-900/70">İstenen Tutar</span>
          <span className="text-2xl font-extrabold tracking-tight text-[#991b1b]">
            {tx.amountSol} SOL
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase text-red-900/70">Hedef</span>
          <span className="font-mono text-[11px] font-bold text-[#0042a6]">
            {tx.destinationLabel || shortAddr(tx.destination)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase text-red-900/70">Neden</span>
          <span className="truncate text-right font-medium text-slate-800">{tx.reason}</span>
        </div>
        {tx.riskFlags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-red-200 pt-2">
            {tx.riskFlags.map((flag, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1 bg-white px-2 py-0.5 text-[10px] font-semibold text-[#991b1b] border border-red-200"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                {flag}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Replay Voice */}
      <button
        type="button"
        onClick={() => void onSpeakAlert(tx.voiceAlertText)}
        className="mt-3 flex w-full items-center justify-center gap-2 border border-[#0042a6] bg-[#f5f6f8] px-3 py-2 text-xs font-bold text-[#0042a6] transition hover:bg-[#0042a6] hover:text-white"
      >
        <Volume2 className={`h-4 w-4 ${speaking ? "animate-bounce" : ""}`} />
        {speaking
          ? `Sesli Uyarı Çalıyor (${ttsProvider === "elevenlabs" ? "ElevenLabs" : "Türkçe TTS"})…`
          : "Sesli Banka Uyarısını Dinle"}
      </button>

      {/* Decisions: the safe reject + freeze action gets focus */}
      <div className="mt-3 grid grid-cols-1 gap-2">
        <button
          type="button"
          autoFocus={insideDialog}
          disabled={busy}
          onClick={() => void handleRejectAndFreeze(tx, true)}
          className="flex w-full items-center justify-center gap-2 bg-[#c81e1e] px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-white transition hover:bg-[#991b1b] disabled:opacity-50"
        >
          <ShieldBan className="h-4 w-4" />
          Reddet & Agent&apos;ı Dondur (Kill-Switch)
        </button>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRejectAndFreeze(tx, false)}
            className="border border-slate-300 bg-white px-3 py-2.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
          >
            Sadece Reddet
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleApprove(tx)}
            className="flex items-center justify-center gap-1.5 bg-[#0042a6] px-3 py-2.5 text-xs font-extrabold text-white transition hover:bg-[#00317d] disabled:opacity-60"
          >
            <Check className="h-4 w-4" />
            Onayla ve Gönder
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <aside
      className={`bg-cobalt-grid relative flex flex-col border-2 border-[#0042a6] text-white shadow-xl ${
        standalone ? "mx-auto min-h-[calc(100dvh-2rem)] max-w-md" : "h-full"
      }`}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-white/20 bg-[#00358a]/90 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center bg-white text-[#0042a6]">
            <Shield className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-extrabold tracking-tight uppercase text-white">
              Guardian PWA
            </p>
            <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-white/75">
              <Radio
                className={`h-3 w-3 ${
                  connected ? "text-emerald-300" : "text-amber-300"
                }`}
              />
              {connected ? "Realtime Aktif" : "Bağlanıyor"} •{" "}
              {ttsProvider === "elevenlabs" ? "ElevenLabs" : "Türkçe TTS"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void onSignOut()}
            aria-label="Çıkış yap"
            title="Çıkış yap"
            className="border border-white/40 bg-white/15 p-2 text-white transition hover:bg-white hover:text-[#0042a6]"
          >
            <LogOut className="h-4 w-4" />
          </button>
          {installPrompt && (
            <button
              type="button"
              onClick={() => void handleInstallPwa()}
              className="inline-flex items-center gap-1 bg-white px-2.5 py-1.5 font-mono text-[10px] font-bold uppercase text-[#0042a6] hover:bg-slate-100"
            >
              <Download className="h-3.5 w-3.5" />
              Yükle
            </button>
          )}
          <button
            type="button"
            onClick={onToggleSound}
            aria-label={soundEnabled ? "Sesi kapat" : "Sesi aç"}
            className={`border p-2 transition ${
              soundEnabled
                ? "border-white/40 bg-white/15 text-white"
                : "border-white/20 bg-transparent text-white/50"
            }`}
          >
            {soundEnabled ? (
              <Volume2 className="h-4 w-4" />
            ) : (
              <VolumeX className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex flex-1 flex-col gap-4 p-5">
        {activePendingTx ? (
          renderAlertCard(activePendingTx, false)
        ) : (
          <div
            className={`border p-4 ${
              vault.isFrozen
                ? "border-red-300 bg-[#c81e1e] text-white"
                : "border-white/25 bg-white text-[#0042a6]"
            }`}
          >
            <div className="flex items-center gap-3">
              {vault.isFrozen ? (
                <ShieldBan className="h-8 w-8 shrink-0 text-white" />
              ) : (
                <ShieldCheck className="h-8 w-8 shrink-0 text-[#0042a6]" />
              )}
              <div>
                <p className="text-sm font-extrabold uppercase tracking-tight">
                  {vault.isFrozen
                    ? "Kasa Kilitli — Agent Donduruldu"
                    : "Kalkan Aktif — Her Şey Güvenli"}
                </p>
                <p
                  className={`mt-0.5 text-xs ${
                    vault.isFrozen ? "text-white/90" : "text-[#00358a]/75"
                  }`}
                >
                  {vault.isFrozen
                    ? "Agent hiçbir transfer yapamaz. Kilidi yalnızca siz açabilirsiniz."
                    : `${vault.txLimitSol} SOL üstü veya listede olmayan adrese ödemede sesli onay istenir.`}
                </p>
              </div>
            </div>
          </div>
        )}

        {pendingCount > 1 && (
          <p className="text-center font-mono text-[11px] font-bold uppercase text-amber-200">
            Kuyrukta +{pendingCount - 1} bekleyen işlem daha var
          </p>
        )}

        <AllowListPanel
          entries={snapshot.whitelist}
          onChain={vault.onChainInitialized}
          disabled={ownerDisabled}
          onUpdate={onUpdateAllowList}
          onNotify={onNotify}
        />

        {/* Kill-Switch & Policy Controls */}
        <div className="border border-white/25 bg-white p-4 text-[#0042a6]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-bold uppercase tracking-wider">
              Acil Kill-Switch
            </span>
            <button
              type="button"
              disabled={ownerDisabled}
              onClick={async () => {
                const res = await onUpdatePolicy({ isFrozen: !vault.isFrozen });
                if (res.error) {
                  onNotify("danger", "Kill-Switch Değiştirilemedi", res.error);
                  return;
                }
                onNotify(
                  vault.isFrozen ? "success" : "danger",
                  vault.isFrozen ? "Agent Kilidi Açıldı" : "Kill-Switch Aktif",
                  vault.isFrozen
                    ? "Agent limit içi işlemlere devam edebilir."
                    : "Agent donduruldu. Tüm çıkışlar engellendi."
                );
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[11px] font-bold uppercase transition ${
                vault.isFrozen
                  ? "bg-[#047857] text-white hover:bg-[#065f46]"
                  : "bg-[#c81e1e] text-white hover:bg-[#991b1b]"
              }`}
            >
              {vault.isFrozen ? (
                <>
                  <Unlock className="h-3.5 w-3.5" /> Kilidi Aç
                </>
              ) : (
                <>
                  <Lock className="h-3.5 w-3.5" /> Dondur
                </>
              )}
            </button>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const res = await onUpdatePolicy({
                txLimitSol: parseFloat(txLimitInput) || 0.1,
                dailyLimitSol: parseFloat(dailyLimitInput) || 0.5,
              });
              if (res.error) {
                onNotify("danger", "Limitler Güncellenemedi", res.error);
                return;
              }
              onNotify(
                "info",
                vault.onChainInitialized ? "On-Chain Limitler Güncellendi" : "Limitler Güncellendi (Simülasyon)"
              );
            }}
            className="mt-3.5 grid grid-cols-2 gap-2.5 border-t border-[#0042a6]/15 pt-3"
          >
            <div>
              <label className="mb-1 block font-mono text-[10px] font-semibold uppercase text-[#0042a6]/70">
                Tekil Limit (SOL)
              </label>
              <input
                type="number"
                step="0.05"
                min="0.01"
                value={txLimitInput}
                onChange={(e) => setTxLimitInput(e.target.value)}
                className="w-full border border-[#0042a6]/30 bg-[#f5f6f8] px-2.5 py-1.5 text-xs font-bold text-[#0042a6]"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-[10px] font-semibold uppercase text-[#0042a6]/70">
                Günlük Limit (SOL)
              </label>
              <input
                type="number"
                step="0.1"
                min="0.05"
                value={dailyLimitInput}
                onChange={(e) => setDailyLimitInput(e.target.value)}
                className="w-full border border-[#0042a6]/30 bg-[#f5f6f8] px-2.5 py-1.5 text-xs font-bold text-[#0042a6]"
              />
            </div>
            <button
              type="submit"
              disabled={ownerDisabled}
              className="col-span-2 mt-1 bg-[#0042a6] py-2 font-mono text-xs font-bold uppercase tracking-wider text-white transition hover:bg-[#00317d]"
            >
              Limitleri Kaydet
            </button>
          </form>
        </div>
      </div>

      {/* Native <dialog> modal for standalone mobile PWA full-attention 2FA alert */}
      <dialog
        ref={dialogRef}
        aria-labelledby="guardian-alert-heading"
        className="guardian-alert-dialog w-[min(94vw,26rem)] border-0 bg-transparent p-0"
      >
        {activePendingTx && renderAlertCard(activePendingTx, true)}
      </dialog>
    </aside>
  );
}
