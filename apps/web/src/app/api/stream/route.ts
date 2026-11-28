import { NextRequest } from "next/server";
import { getSnapshot, subscribeEvents, syncWithSolanaChain } from "@/lib/store";
import { getSessionToken, ownerForToken, requireOwner } from "@/lib/wallet-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = requireOwner(req);
  if ("denied" in auth) return auth.denied;
  const { owner } = auth;

  // Re-checked on every event: signing out (or session expiry) cuts the stream
  const token = getSessionToken(req);
  const stillSignedIn = () => ownerForToken(token) === owner;
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const close = () => {
        cleanup?.();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      };

      const send = (data: unknown) => {
        if (!stillSignedIn()) {
          close();
          return;
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      send({ type: "snapshot", timestamp: new Date().toISOString(), payload: getSnapshot(owner) });

      const unsubscribe = subscribeEvents(owner, (event) => {
        try {
          send(event);
        } catch {
          // Stream closed
        }
      });
      // The first snapshot is the stored view; refresh it from the chain right away
      void syncWithSolanaChain(owner).catch(() => undefined);

      const heartbeat = setInterval(() => {
        if (!stillSignedIn()) {
          close();
          return;
        }
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          clearInterval(heartbeat);
        }
      }, 20000);

      cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
