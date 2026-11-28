import { NextRequest, NextResponse } from "next/server";
import { executeAgentTransfer, hasOwnerState } from "@/lib/store";
import { truncateUtf8 } from "@/lib/solana";
import { getSessionOwner, hasValidAgentKey, isValidAddress } from "@/lib/wallet-auth";
import { allowRequest, tooManyRequests } from "@/lib/rate-limit";
import type { DemoScenario } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  // Two kinds of callers may *request* a transfer:
  //  - the signed-in owner's own demo UI (session cookie): their vault, and they get the snapshot
  //  - a real headless agent with the `x-agent-key` header, naming the vault in `owner`;
  //    it only gets its tx result
  // Neither path can approve anything: decisions need the owner's wallet signature.
  const body = (await req.json().catch(() => ({}))) as {
    amountSol?: number;
    destination?: string;
    reason?: string;
    scenario?: DemoScenario;
    owner?: string;
  };

  const sessionOwner = getSessionOwner(req);
  const isAgent = !sessionOwner && hasValidAgentKey(req);
  if (!sessionOwner && !isAgent) {
    return NextResponse.json(
      {
        ok: false,
        code: "agent_unauthorized",
        error: "Yetkisiz: agent anahtarı (x-agent-key) veya cüzdan girişi gerekli.",
      },
      { status: 401 }
    );
  }

  const owner = sessionOwner ?? body.owner;
  // An agent may only act on vaults whose owner has signed in here at least once
  if (!isValidAddress(owner) || (isAgent && !hasOwnerState(owner))) {
    return NextResponse.json({ error: "Bilinmeyen kasa sahibi (owner)." }, { status: 400 });
  }

  // Every transfer costs the shared agent a fee (and PendingTx rent): cap it per vault
  if (!allowRequest(`transfer:${owner}`, 20, 60_000)) return tooManyRequests();

  const amountSol = Number(body.amountSol);
  if (!Number.isFinite(amountSol) || amountSol <= 0) {
    return NextResponse.json({ error: "Geçerli bir SOL tutarı girin." }, { status: 400 });
  }
  const destination = (body.destination || "").trim();
  if (!isValidAddress(destination)) {
    return NextResponse.json({ error: "Geçerli bir Solana hedef adresi girin." }, { status: 400 });
  }

  try {
    // 64 bytes (not chars) so the stored reason matches what the program accepts
    const reason = truncateUtf8((body.reason || "AI Agent transfer isteği").trim(), 64);
    const result = await executeAgentTransfer(owner, {
      amountSol,
      destination,
      reason,
      scenario: body.scenario ?? "custom",
    });

    if (isAgent) {
      // Don't hand the vault snapshot (balances, other txs, addresses) to the agent
      const { snapshot: _omit, ...agentView } = result;
      void _omit;
      return NextResponse.json(agentView);
    }
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Transfer işlenemedi." },
      { status: 500 }
    );
  }
}
