import { NextRequest, NextResponse } from "next/server";
import { getExplorerTxUrl, requestTestnetAirdrop } from "@/lib/solana";
import { syncWithSolanaChain } from "@/lib/store";
import { requireOwner } from "@/lib/wallet-auth";
import { allowRequest, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/** Read the vault from the chain, or ask the testnet faucet for SOL for the signed-in wallet. */
export async function POST(req: NextRequest) {
  const auth = requireOwner(req);
  if ("denied" in auth) return auth.denied;
  if (!allowRequest(`solana:${auth.owner}`, 20, 60_000)) return tooManyRequests();

  try {
    const body = (await req.json().catch(() => ({}))) as { action?: "airdrop" | "sync" };
    if (body.action === "airdrop") {
      const res = await requestTestnetAirdrop(auth.owner);
      const snapshot = await syncWithSolanaChain(auth.owner);
      return NextResponse.json({
        ...res,
        explorerUrl: res.signature ? getExplorerTxUrl(res.signature) : undefined,
        snapshot,
      });
    }
    return NextResponse.json({ ok: true, snapshot: await syncWithSolanaChain(auth.owner) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Solana işlemi başarısız." },
      { status: 500 }
    );
  }
}
