import { NextRequest, NextResponse } from "next/server";
import { createChallenge, isValidAddress } from "@/lib/wallet-auth";
import { allowRequest, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/** Step 1 of wallet sign-in: a one-time message for the wallet to sign. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { address?: unknown };
  if (!isValidAddress(body.address)) {
    return NextResponse.json({ error: "Geçerli bir Solana adresi gerekli." }, { status: 400 });
  }
  if (!allowRequest(`challenge:${body.address}`, 10, 60_000) || !allowRequest("challenge:all", 300, 60_000)) {
    return tooManyRequests();
  }
  const host = req.headers.get("host") ?? "agentguard";
  return NextResponse.json({ message: createChallenge(body.address, host) });
}
