import crypto from "crypto";
import fs from "fs";
import path from "path";
import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";

/**
 * Sign-in with a Solana wallet.
 *
 * Every visitor owns their own vault, so the session is simply "this browser proved it
 * holds wallet X": the server hands out a one-time message, the wallet signs it
 * (a message, not a transaction: no fee), and the server checks the ed25519 signature.
 * On-chain owner actions are still signed by the wallet itself and verified separately.
 */

export const SESSION_COOKIE = "agentguard_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_CHALLENGES = 2000;
const MAX_SESSIONS = 5000;
const SECRETS_FILE = path.join(process.cwd(), ".agentguard-secrets.json");
// DER header of an ed25519 SubjectPublicKeyInfo; the 32 raw key bytes follow it
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

interface Session {
  owner: string;
  expiresAt: number;
}

const g = globalThis as unknown as {
  __agSessions?: Map<string, Session>;
  __agChallenges?: Map<string, { message: string; expiresAt: number }>;
  __agAgentKey?: string;
};
const sessions = () => (g.__agSessions ??= new Map());
const challenges = () => (g.__agChallenges ??= new Map());

export function isValidAddress(address: unknown): address is string {
  if (typeof address !== "string") return false;
  try {
    return new PublicKey(address).toBase58() === address;
  } catch {
    return false;
  }
}

/** One-time sign-in message for `address`, bound to this site and valid for 5 minutes. */
export function createChallenge(address: string, host: string): string {
  const now = Date.now();
  if (challenges().size >= MAX_PENDING_CHALLENGES) {
    for (const [k, v] of challenges()) if (v.expiresAt < now) challenges().delete(k);
    if (challenges().size >= MAX_PENDING_CHALLENGES) challenges().clear();
  }
  const message = [
    "AgentGuard'a giriş yapıyorsunuz.",
    "Bu bir işlem değildir, ücret ödenmez.",
    `Site: ${host}`,
    `Adres: ${address}`,
    `Kod: ${crypto.randomBytes(12).toString("hex")}`,
    `Zaman: ${new Date(now).toISOString()}`,
  ].join("\n");
  challenges().set(address, { message, expiresAt: now + CHALLENGE_TTL_MS });
  return message;
}

/** Checks the wallet's signature over the pending challenge and opens a session. */
export function verifyChallenge(
  address: string,
  signatureBase64: string
): { ok: true; token: string } | { ok: false; error: string } {
  const pending = challenges().get(address);
  challenges().delete(address); // single use, whatever the outcome
  if (!pending || pending.expiresAt < Date.now()) {
    return { ok: false, error: "Giriş kodunun süresi doldu, tekrar deneyin." };
  }

  let valid = false;
  try {
    const signature = Buffer.from(signatureBase64, "base64");
    const key = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, new PublicKey(address).toBuffer()]),
      format: "der",
      type: "spki",
    });
    valid = signature.length === 64 && crypto.verify(null, Buffer.from(pending.message, "utf8"), key, signature);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: "İmza doğrulanamadı." };

  if (sessions().size >= MAX_SESSIONS) {
    const now = Date.now();
    for (const [k, v] of sessions()) if (v.expiresAt < now) sessions().delete(k);
    // Still full: drop the oldest sessions (Map keeps insertion order)
    for (const k of sessions().keys()) {
      if (sessions().size < MAX_SESSIONS) break;
      sessions().delete(k);
    }
  }
  const token = crypto.randomBytes(32).toString("hex");
  sessions().set(token, { owner: address, expiresAt: Date.now() + SESSION_TTL_MS });
  return { ok: true, token };
}

/** The wallet that owns this session token, or null (used to cut long-lived SSE streams). */
export function ownerForToken(token: string | undefined): string | null {
  if (!token) return null;
  const session = sessions().get(token);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions().delete(token);
    return null;
  }
  return session.owner;
}

export function getSessionToken(req: NextRequest): string | undefined {
  return req.cookies.get(SESSION_COOKIE)?.value;
}

export function getSessionOwner(req: NextRequest): string | null {
  return ownerForToken(getSessionToken(req));
}

/** The signed-in wallet, or a 401 response to return as-is. */
export function requireOwner(req: NextRequest): { owner: string } | { denied: NextResponse } {
  const owner = getSessionOwner(req);
  if (owner) return { owner };
  return {
    denied: NextResponse.json(
      { ok: false, code: "login_required", error: "Önce cüzdanınızla giriş yapın." },
      { status: 401 }
    ),
  };
}

export function revokeSession(req: NextRequest): void {
  const token = getSessionToken(req);
  if (token) sessions().delete(token);
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
    // LAN demo runs over plain http, so `secure` only when served via https
    secure: process.env.NODE_ENV === "production" && process.env.SESSION_COOKIE_SECURE === "1",
  };
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * API key for a real (headless) AI agent calling /api/agent/transfer.
 * `AGENT_API_KEY` env (min 24 chars) or generated once and stored in `.agentguard-secrets.json`.
 * It only allows *requesting* transfers; it can never approve, reject or change policy.
 */
export function getAgentApiKey(): string {
  if (g.__agAgentKey) return g.__agAgentKey;

  const envKey = process.env.AGENT_API_KEY?.trim();
  let key: string | null = envKey && envKey.length >= 24 ? envKey : null;
  if (!key) {
    try {
      const stored = (JSON.parse(fs.readFileSync(SECRETS_FILE, "utf8")) as { agentKey?: string }).agentKey;
      key = stored && stored.length >= 24 ? stored : null;
    } catch {
      key = null;
    }
  }
  if (!key) {
    key = crypto.randomBytes(24).toString("hex");
    try {
      fs.writeFileSync(SECRETS_FILE, JSON.stringify({ agentKey: key }, null, 2), "utf8");
    } catch {
      // Read-only env: key lives only in memory for this process
    }
    console.log(
      "\n[AgentGuard] Agent API anahtarı üretildi (.agentguard-secrets.json → agentKey). Agent istekleri 'x-agent-key' başlığıyla gelmeli.\n"
    );
  }
  g.__agAgentKey = key;
  return key;
}

export function hasValidAgentKey(req: NextRequest): boolean {
  const provided = req.headers.get("x-agent-key")?.trim();
  if (!provided) return false;
  return safeEqual(provided, getAgentApiKey());
}
