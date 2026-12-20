import crypto from "node:crypto";
import { NextResponse } from "next/server";

import { procesarMensajeEntranteWhatsapp } from "@/lib/whatsapp-bot-servicio";

/**
 * Webhook oficial para Meta WhatsApp Cloud API (listo para cuando migres de Baileys a Meta sin
 * cambiar el resto del sistema).
 *
 * - `GET`: responde al reto de verificación de Meta con `WHATSAPP_META_VERIFY_TOKEN`.
 * - `POST`: valida la firma criptográfica `X-Hub-Signature-256` en tiempo constante antes de leer
 *   cualquier mensaje.
 */

export async function GET(request: Request) {
  const verifyToken = process.env.WHATSAPP_META_VERIFY_TOKEN?.trim();
  if (!verifyToken) return new NextResponse("Not configured", { status: 503 });

  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  if (mode === "subscribe" && token && token.length === verifyToken.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(verifyToken))) {
    return new NextResponse(challenge, { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

function firmaValida(rawBody: Buffer, cabecera: string | null, secret: string): boolean {
  if (!cabecera || !cabecera.startsWith("sha256=")) return false;
  const esperada = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(cabecera);
  const b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const secret = process.env.WHATSAPP_META_APP_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ error: "webhook_not_configured" }, { status: 503 });
  }

  const rawBuffer = Buffer.from(await request.arrayBuffer());
  if (!firmaValida(rawBuffer, request.headers.get("x-hub-signature-256"), secret)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  let payload: {
    entry?: Array<{
      changes?: Array<{
        value?: {
          messages?: Array<{
            id?: string;
            from?: string;
            type?: string;
            text?: { body?: string };
            location?: { latitude?: number; longitude?: number };
            interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
          }>;
        };
      }>;
    }>;
  };
  try {
    payload = JSON.parse(rawBuffer.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const m of change.value?.messages ?? []) {
        if (!m.from) continue;
        const texto =
          m.text?.body ??
          m.interactive?.button_reply?.title ??
          m.interactive?.list_reply?.title ??
          "";
        await procesarMensajeEntranteWhatsapp({
          fromPhone: m.from,
          text: texto,
          providerMessageId: m.id,
          messageType: m.type === "location" ? "location" : m.type === "interactive" ? "interactive" : "text",
          latitude: m.location?.latitude,
          longitude: m.location?.longitude
        }).catch((err) => {
          console.error("[webhook-whatsapp] Error procesando mensaje entrante:", err);
        });
      }
    }
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
