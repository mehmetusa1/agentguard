import { NextRequest, NextResponse } from "next/server";
import { getSnapshot, syncWithSolanaChain } from "@/lib/store";
import { requireOwner } from "@/lib/wallet-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = requireOwner(req);
  if ("denied" in auth) return auth.denied;

  const shouldSync = req.nextUrl.searchParams.get("sync") === "1";
  const snapshot = shouldSync ? await syncWithSolanaChain(auth.owner) : getSnapshot(auth.owner);
  return NextResponse.json(snapshot);
}
