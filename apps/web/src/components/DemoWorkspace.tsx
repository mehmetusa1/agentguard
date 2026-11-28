"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Bot, Layers, Smartphone, Wallet, LogOut } from "lucide-react";
import { useAgentGuard } from "@/hooks/useAgentGuard";
import { AgentSimulator } from "./AgentSimulator";
import { GuardianPhone } from "./GuardianPhone";
import { ToastStack, type ToastMessage } from "./ToastStack";

interface DemoWorkspaceProps {
  mode: "split" | "agent" | "guardian";
}

function BrandMark({ inverted = false }: { inverted?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      {/* Shield with a voice waveform: the vault that speaks */}
      <svg
        width="28"
        height="28"
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
        className={inverted ? "text-white" : "text-[#0042a6]"}
      >
        <path
          d="M32 4L57.2 10.7V32C57.2 47.7 45.4 55.5 32 60C18.6 55.5 6.8 47.7 6.8 32V10.7Z"
          fill="currentColor"
        />
        <polyline
          points="15.2,29.8 18.9,32.6 22.7,25.3 26.4,38.7 30.1,15.2 33.9,46.6 37.6,17.4 41.3,36.5 45.1,26.4 48.8,29.8"
          stroke={inverted ? "#0042a6" : "#ffffff"}
          strokeWidth="3.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span
        className={`text-lg font-bold tracking-[-0.03em] ${
          inverted ? "text-white" : "text-[#0042a6]"
        }`}
      >
        AgentGuard
      </span>
    </span>
  );
}

function SignInScreen({ onSignIn }: { onSignIn: () => Promise<{ ok: boolean; error?: string }> }) {
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  return (
    <main className="bg-cobalt-grid flex min-h-dvh items-center justify-center p-4 text-white">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">
        <BrandMark inverted />
        <p className="text-sm leading-relaxed text-white/90">
          AI agent&apos;ın için kendi kasanı aç. Giriş için cüzdanınla bir mesaj imzalarsın: bu bir
          işlem değildir, ücret ödenmez.
        </p>
        <button
          type="button"
          disabled={working}
          onClick={async () => {
            setWorking(true);
            const res = await onSignIn();
            setWorking(false);
            setError(res.ok ? null : res.error || "Giriş yapılamadı.");
          }}
          className="inline-flex w-full items-center justify-center gap-2 bg-white px-4 py-3 font-mono text-xs font-extrabold uppercase tracking-wider text-[#0042a6] transition hover:bg-slate-100 disabled:opacity-60"
        >
          <Wallet className="h-4 w-4" />
          {working ? "Cüzdanda onay bekleniyor…" : "Phantom ile giriş yap"}
        </button>
        {error && (
          <p role="alert" className="w-full bg-white/10 px-3 py-2 text-xs font-semibold text-white">
            {error}
          </p>
        )}
        <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-white/60">
          Solana Testnet • Phantom&apos;da Testnet modunu aç
        </p>
      </div>
    </main>
  );
}

export function DemoWorkspace({ mode }: DemoWorkspaceProps) {
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const notify = useCallback(
    (tone: ToastMessage["tone"], title: string, detail?: string) => {
      setToast({ id: String(Date.now()), tone, title, detail });
    },
    []
  );

  const guard = useAgentGuard({
    enableVoiceAlerts: mode !== "agent",
  });

  if (guard.owner === null) {
    // Every visitor signs in with their own wallet and only ever sees their own vault
    return <SignInScreen onSignIn={guard.signIn} />;
  }

  if (!guard.snapshot) {
    return (
      <main className="bg-cobalt-grid flex min-h-dvh items-center justify-center p-6 text-white">
        <div className="flex flex-col items-center gap-4 text-center">
          <BrandMark inverted />
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-white/80">
            PolicyVault Yükleniyor…
          </p>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-dvh bg-[#f5f6f8] text-[#00358a]">
      {/* Sticky Minimal Architectural Header */}
      <header className="sticky top-0 z-30 border-b border-white/15 bg-[#0042a6]/95 text-white backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-8">
          <Link href="/" className="flex items-center gap-3">
            <BrandMark inverted />
            <span className="hidden border border-white/30 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-widest text-white/90 sm:inline-block">
              Solana Testnet
            </span>
          </Link>

          <nav className="flex items-center gap-1 border border-white/25 bg-[#00358a]/70 p-1 text-xs">
            <Link
              href="/"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold transition ${
                mode === "split"
                  ? "bg-white text-[#0042a6]"
                  : "text-white/80 hover:text-white"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Canlı Demo
            </Link>
            <Link
              href="/agent"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold transition ${
                mode === "agent"
                  ? "bg-white text-[#0042a6]"
                  : "text-white/80 hover:text-white"
              }`}
            >
              <Bot className="h-3.5 w-3.5" />
              Agent
            </Link>
            <Link
              href="/guardian"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold transition ${
                mode === "guardian"
                  ? "bg-white text-[#0042a6]"
                  : "text-white/80 hover:text-white"
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
              Guardian PWA
              {guard.pendingTxs.length > 0 && (
                <span className="ml-0.5 bg-[#c81e1e] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                  {guard.pendingTxs.length}
                </span>
              )}
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            {guard.owner && (
              <div className="flex items-center gap-1.5 border border-white/30 bg-white/10 px-2.5 py-1.5 text-xs">
                <Wallet className="h-3.5 w-3.5 text-emerald-300" />
                <span className="font-mono text-[11px] font-bold text-white">
                  {guard.walletName ? `${guard.walletName}: ` : ""}
                  {guard.owner.slice(0, 4)}…{guard.owner.slice(-4)}
                </span>
                <button
                  type="button"
                  onClick={() => void guard.signOut()}
                  aria-label="Çıkış yap"
                  className="ml-1 text-white/75 hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {mode === "split" && (
        <>
          {/* Hero */}
          <section className="bg-cobalt-grid relative overflow-hidden border-b border-white/15 text-white">
            <div className="mx-auto max-w-7xl px-4 py-12 sm:px-8 sm:py-16">
              <div className="flex items-center justify-between font-mono text-xs uppercase tracking-[0.18em] text-white/75">
                <span>Dev3pack Global Hackathon • SuperteamTR</span>
                <span>Solana Testnet</span>
              </div>

              <div className="mt-6 flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
                <h1 className="display-editorial text-[clamp(3.2rem,9.5vw,7.4rem)] text-white">
                  AGENT
                  <span className="block sm:inline">GUARD</span>
                </h1>

                <a
                  href="#live-demo"
                  aria-label="Canlı Demoya Geç"
                  className="inline-flex h-16 w-16 shrink-0 items-center justify-center border-2 border-white text-white transition hover:bg-white hover:text-[#0042a6]"
                >
                  <ArrowUpRight className="h-9 w-9 stroke-[2.5]" />
                </a>
              </div>

              <div className="mt-8 grid grid-cols-1 gap-8 border-t border-white/20 pt-6 md:grid-cols-12 md:items-end">
                <p className="text-sm leading-relaxed text-white/90 sm:text-base md:col-span-6">
                  Banka şüpheli işlemde seni arar; AgentGuard&apos;da telefonun konuşur. AI
                  agent yalnızca <strong className="text-white">güvenli listedeki adreslere,
                  limit altında</strong> ödeme yapabilir. Gerisi kontratta bekler ve sesli
                  onayın olmadan para çıkmaz.
                </p>

                <div className="grid grid-cols-2 gap-4 text-xs md:col-span-6 md:justify-items-end">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-widest text-white/60">
                      Kontrat
                    </p>
                    <p className="mt-1 font-bold text-white">Anchor PolicyVault</p>
                  </div>
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-widest text-white/60">
                      Zincirde zorunlu
                    </p>
                    <p className="mt-1 font-bold text-white">Limit • Adres listesi • Kill-Switch</p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Live demo */}
          <section id="live-demo" className="bg-paper-grid py-12 sm:py-16">
            <div className="mx-auto max-w-7xl px-4 sm:px-8">
              <div className="mb-10 grid grid-cols-1 gap-6 md:grid-cols-12 md:items-end">
                <div className="md:col-span-7">
                  <h2 className="display-editorial text-4xl text-[#0042a6] sm:text-6xl">
                    CANLI 2FA
                    <br />
                    DEMO MERKEZİ
                  </h2>
                </div>
                <div className="flex flex-col items-start gap-3 md:col-span-5 md:items-end md:text-right">
                  <p className="text-sm leading-relaxed text-[#00358a]/80">
                    Soldan bir senaryo çalıştır; sağdaki{" "}
                    <strong className="text-[#0042a6]">Guardian</strong> ekranı anında tepki verir.
                  </p>
                  <Link
                    href="/guardian"
                    target="_blank"
                    className="inline-flex items-center gap-1.5 border border-[#0042a6] bg-white px-4 py-2 font-mono text-xs font-bold uppercase tracking-wide text-[#0042a6] transition hover:bg-[#0042a6] hover:text-white"
                  >
                    Guardian PWA&apos;yı Ayrı Sekmede Aç
                    <ArrowUpRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
                <div className="lg:col-span-7 xl:col-span-8">
                  <AgentSimulator
                    snapshot={guard.snapshot}
                    busy={guard.busy}
                    onTriggerTransfer={guard.triggerTransfer}
                    onSolanaAction={guard.solanaAction}
                    onResetDemo={async () => {
                      const res = await guard.updatePolicy({ resetDemo: true });
                      if (res.error) {
                        notify("warning", "Demo Sıfırlanamadı", res.error);
                        return;
                      }
                      notify("info", "Demo Sıfırlandı", "İşlem geçmişi temizlendi.");
                    }}
                    onNotify={notify}
                  />
                </div>

                <div className="lg:col-span-5 xl:col-span-4">
                  <GuardianPhone
                    snapshot={guard.snapshot}
                    connected={guard.connected}
                    busy={guard.busy}
                    speaking={guard.speaking}
                    ttsProvider={guard.ttsProvider}
                    soundEnabled={guard.soundEnabled}
                    onToggleSound={() => guard.setSoundEnabled((v) => !v)}
                    activePendingTx={guard.activePendingTx}
                    pendingCount={guard.pendingTxs.length}
                    onSpeakAlert={guard.speakAlert}
                    onDecide={guard.decidePending}
                    onUpdatePolicy={guard.updatePolicy}
                    onUpdateAllowList={guard.updateAllowList}
                    onSignOut={guard.signOut}
                    onNotify={notify}
                  />
                </div>
              </div>
            </div>
          </section>

        </>
      )}

      {mode === "agent" && (
        <main className="bg-paper-grid min-h-[calc(100dvh-64px)] py-8">
          <div className="mx-auto max-w-4xl px-4 sm:px-8">
            <AgentSimulator
              snapshot={guard.snapshot}
              busy={guard.busy}
              onTriggerTransfer={guard.triggerTransfer}
              onSolanaAction={guard.solanaAction}
              onResetDemo={async () => {
                const res = await guard.updatePolicy({ resetDemo: true });
                if (res.error) {
                  notify("warning", "Demo Sıfırlanamadı", res.error);
                  return;
                }
                notify("info", "Demo Sıfırlandı");
              }}
              onNotify={notify}
            />
          </div>
        </main>
      )}

      {mode === "guardian" && (
        <main className="bg-paper-grid min-h-[calc(100dvh-64px)] px-4 py-6">
          <GuardianPhone
            snapshot={guard.snapshot}
            connected={guard.connected}
            busy={guard.busy}
            speaking={guard.speaking}
            ttsProvider={guard.ttsProvider}
            soundEnabled={guard.soundEnabled}
            onToggleSound={() => guard.setSoundEnabled((v) => !v)}
            activePendingTx={guard.activePendingTx}
            pendingCount={guard.pendingTxs.length}
            standalone
            onSpeakAlert={guard.speakAlert}
            onDecide={guard.decidePending}
            onUpdatePolicy={guard.updatePolicy}
            onUpdateAllowList={guard.updateAllowList}
            onSignOut={guard.signOut}
            onNotify={notify}
          />
        </main>
      )}

      <ToastStack toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
