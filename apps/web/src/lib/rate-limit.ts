import { NextResponse } from "next/server";

/**
 * Small in-memory fixed-window limiter. Anyone can sign in with a free testnet wallet,
 * so without it one visitor could drain the shared agent's fee wallet or flood the server.
 */
const MAX_KEYS = 10_000;
const g = globalThis as unknown as { __agRate?: Map<string, { count: number; resetAt: number }> };

export function allowRequest(key: string, limit: number, windowMs: number): boolean {
  g.__agRate ??= new Map();
  const now = Date.now();
  if (g.__agRate.size > MAX_KEYS) {
    for (const [k, v] of g.__agRate) if (v.resetAt < now) g.__agRate.delete(k);
    if (g.__agRate.size > MAX_KEYS) g.__agRate.clear();
  }
  const entry = g.__agRate.get(key);
  if (!entry || entry.resetAt < now) {
    g.__agRate.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}

export function tooManyRequests(): NextResponse {
  return NextResponse.json(
    { ok: false, code: "rate_limited", error: "Çok fazla istek. Biraz bekleyip tekrar deneyin." },
    { status: 429, headers: { "Retry-After": "60" } }
  );
}
