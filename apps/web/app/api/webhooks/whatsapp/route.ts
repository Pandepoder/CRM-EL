import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { schema } from "@tonala/shared/database";

import { getDatabaseClient } from "@/lib/db-client";
import { procesarMensajeEntranteWhatsapp } from "@/lib/whatsapp-bot-servicio";

/**
 * Webhook oficial para Meta WhatsApp Cloud API (listo para cuando se migre del modo temporal
 * Baileys QR a Meta sin cambiar el resto del sistema).
 *
 * - `GET`: responde al reto de verificación de Meta con `WHATSAPP_META_VERIFY_TOKEN`.
 * - `POST`: valida la firma criptográfica `X-Hub-Signature-256` en tiempo constante antes de leer
 *   cualquier mensaje, descarga audios/imágenes mediante Graph API si vienen adjuntos y actualiza
 *   recibos de entrega (`statuses`).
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

async function descargarMediaMeta(mediaId: string, maxBytes: number): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const token = process.env.WHATSAPP_META_ACCESS_TOKEN?.trim();
  if (!token || !/^[A-Za-z0-9_-]{4,120}$/.test(mediaId)) return null;
  try {
    const metaRes = await fetch(`https://graph.facebook.com/v22.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!metaRes.ok) return null;
    const meta = (await metaRes.json()) as { url?: string; mime_type?: string };
    if (!meta.url) return null;

    const fileRes = await fetch(meta.url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!fileRes.ok) return null;
    const arr = await fileRes.arrayBuffer();
    if (arr.byteLength === 0 || arr.byteLength > maxBytes) return null;
    return {
      buffer: Buffer.from(arr),
      mimeType: meta.mime_type || fileRes.headers.get("content-type") || "application/octet-stream"
    };
  } catch {
    return null;
  }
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
            image?: { id?: string; caption?: string; mime_type?: string };
            audio?: { id?: string; mime_type?: string };
            location?: { latitude?: number; longitude?: number };
            interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
          }>;
          statuses?: Array<{
            id?: string;
            status?: string;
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

  const uploadsDir = path.resolve(process.env.WHATSAPP_UPLOADS_DIR || path.join(process.cwd(), "public", "uploads"));

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const st of change.value?.statuses ?? []) {
        if (!st.id || !st.status) continue;
        if (st.status === "sent" || st.status === "delivered" || st.status === "read" || st.status === "failed") {
          await getDatabaseClient()
            .update(schema.inboxMessages)
            .set({ deliveryStatus: st.status })
            .where(eq(schema.inboxMessages.providerMessageId, st.id))
            .catch(() => {});
        }
      }

      for (const m of change.value?.messages ?? []) {
        if (!m.from) continue;
        const texto =
          m.text?.body ??
          m.image?.caption ??
          m.interactive?.button_reply?.title ??
          m.interactive?.list_reply?.title ??
          "";

        let messageType: "text" | "audio" | "image" | "location" | "interactive" = "text";
        let mediaFileName: string | undefined;
        let mediaBase64: string | undefined;
        let mediaMimeType: string | undefined;

        if (m.type === "location") {
          messageType = "location";
        } else if (m.type === "interactive") {
          messageType = "interactive";
        } else if (m.type === "audio" && m.audio?.id) {
          messageType = "audio";
          const media = await descargarMediaMeta(m.audio.id, 8 * 1024 * 1024);
          if (media) {
            mediaBase64 = media.buffer.toString("base64");
            mediaMimeType = m.audio.mime_type || media.mimeType || "audio/ogg";
          }
        } else if (m.type === "image" && m.image?.id) {
          messageType = "image";
          const media = await descargarMediaMeta(m.image.id, 10 * 1024 * 1024);
          if (media) {
            const mime = m.image.mime_type || media.mimeType || "image/jpeg";
            const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
            const nombreArchivo = `wa-${crypto.randomUUID()}.${ext}`;
            await fs.mkdir(uploadsDir, { recursive: true });
            await fs.writeFile(path.join(uploadsDir, nombreArchivo), media.buffer);
            mediaFileName = nombreArchivo;
            mediaBase64 = media.buffer.toString("base64");
            mediaMimeType = mime;
          }
        }

        await procesarMensajeEntranteWhatsapp({
          fromPhone: m.from,
          text: texto,
          providerMessageId: m.id,
          messageType,
          mediaFileName,
          mediaBase64,
          mediaMimeType,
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
