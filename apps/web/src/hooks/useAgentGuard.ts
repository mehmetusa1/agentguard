"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppSnapshot, DemoScenario, RealtimeEvent, TxRequest } from "@/lib/types";
import {
  detectBrowserWallet,
  signApprovePendingWithWallet,
  signInitializeVaultWithWallet,
  signLoginMessage,
  signRejectPendingWithWallet,
  signSetAllowedWithWallet,
  signSetFrozenWithWallet,
  signUpdatePolicyWithWallet,
  type DetectedWallet,
} from "@/lib/wallet-client";

const NO_WALLET_MSG =
  "Tarayıcıda Phantom veya Solflare bulunamadı. Phantom'u kurup ayarlardan Testnet moduna geçin.";

export function playBankAlertChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [880, 660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.14);
      gain.gain.setValueAtTime(0.14, ctx.currentTime + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.14 + 0.13);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.14);
      osc.stop(ctx.currentTime + i * 0.14 + 0.13);
    });
  } catch {
    // AudioContext may require user interaction first
  }
}

type Result = { error?: string; explorerUrl?: string; signature?: string };

export function useAgentGuard(options?: { enableVoiceAlerts?: boolean }) {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [ttsProvider, setTtsProvider] = useState<"elevenlabs" | "web-speech">("web-speech");
  const [soundEnabled, setSoundEnabled] = useState(true);
  // Signed-in wallet (undefined = still checking, null = signed out)
  const [owner, setOwner] = useState<string | null | undefined>(undefined);
  const [walletName, setWalletName] = useState<string | null>(null);
  const walletRef = useRef<DetectedWallet | null>(null);

  const signedOut = useCallback(() => {
    setOwner(null);
    setSnapshot(null);
  }, []);

  // Restore an existing session; reconnect the wallet silently if the user already trusted the site
  useEffect(() => {
    fetch("/api/auth/session", { cache: "no-store" })
      .then((r) => r.json())
      .then(async (d: { owner?: string | null }) => {
        const sessionOwner = d.owner ?? null;
        if (sessionOwner) {
          const detected = detectBrowserWallet();
          if (detected) {
            try {
              const resp = await detected.provider.connect({ onlyIfTrusted: true });
              if (resp.publicKey.toBase58() === sessionOwner) {
                walletRef.current = detected;
                setWalletName(detected.name);
              }
            } catch {
              // Not trusted yet: we'll ask the wallet when a signature is needed
            }
          }
        }
        setOwner(sessionOwner);
      })
      .catch(() => setOwner(null));
  }, []);

  /** The wallet of the signed-in owner, connecting it if needed. */
  const ownerWallet = useCallback(async (): Promise<DetectedWallet> => {
    if (!owner) throw new Error("Önce cüzdanınızla giriş yapın.");
    let wallet = walletRef.current;
    if (!wallet) {
      wallet = detectBrowserWallet();
      if (!wallet) throw new Error(NO_WALLET_MSG);
      const resp = await wallet.provider.connect();
      if (resp.publicKey.toBase58() !== owner) {
        throw new Error("Cüzdanda farklı bir hesap seçili. Giriş yaptığınız hesaba geçin.");
      }
      walletRef.current = wallet;
      setWalletName(wallet.name);
    }
    return wallet;
  }, [owner]);

  const signIn = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const detected = detectBrowserWallet();
    if (!detected) return { ok: false, error: NO_WALLET_MSG };
    try {
      const resp = await detected.provider.connect();
      const address = resp.publicKey.toBase58();
      const ch = await fetch("/api/auth/challenge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      }).then((r) => r.json());
      if (!ch.message) return { ok: false, error: ch.error || "Giriş başlatılamadı." };

      const signature = await signLoginMessage(detected.provider, ch.message);
      const res = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, signature }),
      });
      const data = await res.json();
      if (!res.ok) return { ok: false, error: data.error || "Giriş yapılamadı." };

      walletRef.current = detected;
      setWalletName(detected.name);
      setOwner(address);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Cüzdan imzası iptal edildi." };
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await fetch("/api/auth/session", { method: "DELETE" });
      await walletRef.current?.provider.disconnect();
    } catch {
      // Ignore
    } finally {
      walletRef.current = null;
      setWalletName(null);
      signedOut();
    }
  }, [signedOut]);

  /** POST to an owner-only endpoint; drops back to the sign-in screen on 401. */
  const post = useCallback(
    async (url: string, body: unknown) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (res.status === 401 && data?.code === "login_required") signedOut();
      if (data?.snapshot) setSnapshot(data.snapshot);
      return data;
    },
    [signedOut]
  );

  const spokenIdsRef = useRef<Set<string>>(new Set());
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const speakAlert = useCallback(async (text: string) => {
    if (!soundEnabledRef.current) return;
    setSpeaking(true);
    playBankAlertChime();

    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });

      const contentType = res.headers.get("content-type") || "";
      if (res.ok && contentType.includes("audio/")) {
        setTtsProvider("elevenlabs");
        const url = URL.createObjectURL(await res.blob());
        audioRef.current?.pause();
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = audio.onerror = () => {
          setSpeaking(false);
          URL.revokeObjectURL(url);
        };
        await audio.play().catch(() => setSpeaking(false));
        return;
      }

      // Fallback: the browser's own Turkish voice
      setTtsProvider("web-speech");
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = "tr-TR";
        utter.rate = 1.03;
        const trVoice = window.speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith("tr"));
        if (trVoice) utter.voice = trVoice;
        utter.onend = utter.onerror = () => setSpeaking(false);
        window.speechSynthesis.speak(utter);
      } else {
        setSpeaking(false);
      }
    } catch {
      setSpeaking(false);
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  useEffect(() => {
    // Vault data belongs to the signed-in wallet: no stream while signed out
    if (!owner) {
      setConnected(false);
      return;
    }

    let closed = false;
    let es: EventSource | null = null;

    const connect = () => {
      if (closed) return;
      es = new EventSource("/api/stream");
      es.onopen = () => setConnected(true);
      es.onerror = () => {
        setConnected(false);
        es?.close();
        if (closed) return;
        // The server cuts the stream when the session ends; don't retry blindly into 401s
        fetch("/api/auth/session", { cache: "no-store" })
          .then((r) => r.json())
          .then((d: { owner?: string | null }) => {
            if (closed) return;
            if (d.owner === owner) setTimeout(connect, 2000);
            else signedOut();
          })
          .catch(() => {
            if (!closed) setTimeout(connect, 2000);
          });
      };
      es.onmessage = (evt) => {
        try {
          const event = JSON.parse(evt.data) as RealtimeEvent;
          setSnapshot(event.payload);
          setTtsProvider(event.payload.integrations.elevenlabs ? "elevenlabs" : "web-speech");

          if (event.type === "tx_created" && event.highlightTxId) {
            const tx = event.payload.txRequests.find((t) => t.id === event.highlightTxId);
            if (tx && tx.status === "pending" && !spokenIdsRef.current.has(tx.id)) {
              spokenIdsRef.current.add(tx.id);
              if (options?.enableVoiceAlerts) void speakAlert(tx.voiceAlertText);
            }
          }
        } catch {
          // Ignore malformed SSE event
        }
      };
    };

    connect();
    return () => {
      closed = true;
      es?.close();
    };
  }, [owner, options?.enableVoiceAlerts, speakAlert, signedOut]);

  const pendingTxs = useMemo(
    () => (snapshot?.txRequests ?? []).filter((t) => t.status === "pending"),
    [snapshot]
  );
  const activePendingTx = pendingTxs[0] ?? null;
  const onChain = Boolean(snapshot?.vault.onChainInitialized);

  /** Runs an owner action: on-chain the wallet signs first, then the server verifies it. */
  const ownerAction = useCallback(
    async (
      url: string,
      body: Record<string, unknown>,
      sign?: (wallet: DetectedWallet, ownerAddr: string, programId: string) => Promise<string>
    ): Promise<Result> => {
      setBusy(true);
      try {
        let externalSignature: string | undefined;
        if (sign && onChain && snapshot && owner) {
          externalSignature = await sign(await ownerWallet(), owner, snapshot.vault.programId);
        }
        return (await post(url, { ...body, externalSignature })) as Result;
      } catch (err) {
        return { error: err instanceof Error ? err.message : "Cüzdan imzası iptal edildi." };
      } finally {
        setBusy(false);
      }
    },
    [onChain, owner, ownerWallet, post, snapshot]
  );

  const triggerTransfer = useCallback(
    async (input: { amountSol: number; destination: string; reason: string; scenario?: DemoScenario }) => {
      setBusy(true);
      try {
        return (await post("/api/agent/transfer", input)) as {
          tx?: TxRequest;
          blockedByFreeze?: boolean;
          error?: string;
        };
      } finally {
        setBusy(false);
      }
    },
    [post]
  );

  const decidePending = useCallback(
    (id: string, action: "approve" | "reject", alsoFreeze = false) => {
      stopSpeaking();
      const tx = snapshot?.txRequests.find((t) => t.id === id);
      const needsChain = tx?.mode === "onchain" && tx.onchainNonce !== null;
      return ownerAction(
        "/api/guardian/decide",
        { id, action, alsoFreeze },
        needsChain && tx && snapshot
          ? (wallet, ownerAddr, programId) =>
              action === "approve"
                ? signApprovePendingWithWallet({
                    provider: wallet.provider,
                    ownerPubkey: ownerAddr,
                    programId,
                    nonce: tx.onchainNonce!,
                    destination: tx.destination,
                    agentPubkey: snapshot.vault.agentPubkey,
                  })
                : signRejectPendingWithWallet({
                    provider: wallet.provider,
                    ownerPubkey: ownerAddr,
                    programId,
                    nonce: tx.onchainNonce!,
                    alsoFreeze,
                    agentPubkey: snapshot.vault.agentPubkey,
                  })
          : undefined
      );
    },
    [ownerAction, snapshot, stopSpeaking]
  );

  const updatePolicy = useCallback(
    (payload: { txLimitSol?: number; dailyLimitSol?: number; isFrozen?: boolean; resetDemo?: boolean }) => {
      if (payload.resetDemo) return ownerAction("/api/policy", payload);
      return ownerAction("/api/policy", payload, (wallet, ownerAddr, programId) =>
        typeof payload.isFrozen === "boolean"
          ? signSetFrozenWithWallet({ provider: wallet.provider, ownerPubkey: ownerAddr, programId, frozen: payload.isFrozen })
          : signUpdatePolicyWithWallet({
              provider: wallet.provider,
              ownerPubkey: ownerAddr,
              programId,
              txLimitSol: payload.txLimitSol ?? snapshot!.vault.txLimitSol,
              dailyLimitSol: payload.dailyLimitSol ?? snapshot!.vault.dailyLimitSol,
            })
      );
    },
    [ownerAction, snapshot]
  );

  const updateAllowList = useCallback(
    (payload: { action: "add" | "remove"; address: string; label?: string }) =>
      ownerAction("/api/allowlist", payload, (wallet, ownerAddr, programId) =>
        signSetAllowedWithWallet({
          provider: wallet.provider,
          ownerPubkey: ownerAddr,
          programId,
          address: payload.address,
          allowed: payload.action === "add",
        })
      ),
    [ownerAction]
  );

  /** Opens the vault on-chain (the owner's wallet signs and funds it), asks the faucet, or re-syncs. */
  const solanaAction = useCallback(
    async (action: "airdrop" | "init" | "sync"): Promise<Result & { ok: boolean; ownerAddress?: string }> => {
      if (action !== "init") return post("/api/solana", { action });
      if (!snapshot?.vault.onChainEnabled) {
        return { ok: false, error: "Kontrat henüz testnet'e yüklenmedi; şu an simülasyon modundasınız." };
      }
      setBusy(true);
      try {
        const wallet = await ownerWallet();
        const signature = await signInitializeVaultWithWallet({
          provider: wallet.provider,
          ownerPubkey: owner!,
          agentPubkey: snapshot.vault.agentPubkey,
          programId: snapshot.vault.programId,
          txLimitSol: snapshot.vault.txLimitSol,
          dailyLimitSol: snapshot.vault.dailyLimitSol,
          allowedDestinations: snapshot.whitelist.map((w) => w.address),
          depositSol: 0.25,
        });
        await post("/api/solana", { action: "sync" });
        return { ok: true, signature };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "Cüzdan işlemi iptal edildi." };
      } finally {
        setBusy(false);
      }
    },
    [owner, ownerWallet, post, snapshot]
  );

  return {
    snapshot,
    connected,
    busy,
    speaking,
    ttsProvider,
    soundEnabled,
    setSoundEnabled,
    pendingTxs,
    activePendingTx,
    speakAlert,
    stopSpeaking,
    triggerTransfer,
    decidePending,
    updatePolicy,
    updateAllowList,
    solanaAction,
    owner,
    walletName,
    signIn,
    signOut,
  };
}
