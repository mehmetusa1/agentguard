import { NextRequest, NextResponse } from "next/server";
import { updateVaultPolicy } from "@/lib/store";
import { requireOwner } from "@/lib/wallet-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = requireOwner(req);
  if ("denied" in auth) return auth.denied;

  try {
    const body = (await req.json()) as {
      txLimitSol?: number;
      dailyLimitSol?: number;
      isFrozen?: boolean;
      resetDemo?: boolean;
      externalSignature?: string;
    };
    const result = await updateVaultPolicy(auth.owner, body);
    return NextResponse.json(result, { status: result.error ? 400 : 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Politika güncellenemedi." },
      { status: 500 }
    );
  }
}
