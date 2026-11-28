import { NextRequest, NextResponse } from "next/server";
import { updateAllowList } from "@/lib/store";
import { isValidAddress, requireOwner } from "@/lib/wallet-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = requireOwner(req);
  if ("denied" in auth) return auth.denied;

  try {
    const body = (await req.json()) as {
      action?: "add" | "remove";
      address?: string;
      label?: string;
      externalSignature?: string;
    };
    if (body.action !== "add" && body.action !== "remove") {
      return NextResponse.json({ error: "action (add|remove) zorunludur." }, { status: 400 });
    }
    const address = (body.address || "").trim();
    if (!isValidAddress(address)) {
      return NextResponse.json({ error: "Geçerli bir Solana adresi girin." }, { status: 400 });
    }

    const result = await updateAllowList(auth.owner, {
      action: body.action,
      address,
      label: body.label,
      externalSignature: body.externalSignature,
    });
    return NextResponse.json(result, { status: result.error ? 400 : 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Adres listesi güncellenemedi." },
      { status: 500 }
    );
  }
}
