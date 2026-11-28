import { NextRequest, NextResponse } from "next/server";
import {
  SESSION_COOKIE,
  getSessionOwner,
  isValidAddress,
  revokeSession,
  sessionCookieOptions,
  verifyChallenge,
} from "@/lib/wallet-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return NextResponse.json({ owner: getSessionOwner(req) });
}

/** Step 2 of wallet sign-in: the signed challenge opens a session for that wallet. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { address?: unknown; signature?: unknown };
  if (!isValidAddress(body.address) || typeof body.signature !== "string") {
    return NextResponse.json({ error: "Adres ve imza gerekli." }, { status: 400 });
  }
  const result = verifyChallenge(body.address, body.signature);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 401 });

  const res = NextResponse.json({ owner: body.address });
  res.cookies.set(SESSION_COOKIE, result.token, sessionCookieOptions());
  return res;
}

export async function DELETE(req: NextRequest) {
  revokeSession(req);
  const res = NextResponse.json({ owner: null });
  res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
  return res;
}
