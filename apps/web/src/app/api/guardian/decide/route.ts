import { NextRequest, NextResponse } from "next/server";
import { decidePendingTx } from "@/lib/store";
import { requireOwner } from "@/lib/wallet-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = requireOwner(req);
  if ("denied" in auth) return auth.denied;

  try {
    const body = (await req.json()) as {
      id?: string;
      action?: "approve" | "reject";
      alsoFreeze?: boolean;
      externalSignature?: string;
    };
    if (!body.id || (body.action !== "approve" && body.action !== "reject")) {
      return NextResponse.json({ error: "id ve action (approve|reject) zorunludur." }, { status: 400 });
    }

    const result = await decidePendingTx(auth.owner, {
      id: body.id,
      action: body.action,
      alsoFreeze: Boolean(body.alsoFreeze),
      externalSignature: body.externalSignature,
    });
    return NextResponse.json(result, { status: result.error ? 400 : 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Karar işlenemedi." },
      { status: 500 }
    );
  }
}
