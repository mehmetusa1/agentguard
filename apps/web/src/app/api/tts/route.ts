import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/lib/wallet-auth";
import { allowRequest, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  // Otherwise anyone on the network could spend the ElevenLabs quota
  const auth = requireOwner(req);
  if ("denied" in auth) return auth.denied;
  // Protects the ElevenLabs quota when a key is configured
  if (!allowRequest(`tts:${auth.owner}`, 15, 60_000)) return tooManyRequests();

  try {
    const body = (await req.json()) as { text?: string };
    const text = (body.text || "").trim().slice(0, 450);
    if (!text) {
      return NextResponse.json({ error: "Metin boş olamaz." }, { status: 400 });
    }

    const apiKey = process.env.ELEVENLABS_API_KEY;
    const voiceId = process.env.ELEVENLABS_VOICE_ID || "pNInz6obpgDQGcFmaJgB";

    if (!apiKey) {
      return NextResponse.json({
        fallback: true,
        provider: "web-speech",
        text,
      });
    }

    const upstream = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: "eleven_multilingual_v2",
          voice_settings: {
            stability: 0.55,
            similarity_boost: 0.78,
            style: 0.25,
            use_speaker_boost: true,
          },
        }),
      }
    );

    if (!upstream.ok) {
      return NextResponse.json({
        fallback: true,
        provider: "web-speech",
        text,
        reason: `ElevenLabs HTTP ${upstream.status}`,
      });
    }

    const audioBuffer = await upstream.arrayBuffer();
    return new Response(audioBuffer, {
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
        "X-TTS-Provider": "elevenlabs",
      },
    });
  } catch {
    return NextResponse.json({
      fallback: true,
      provider: "web-speech",
    });
  }
}
