import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";

import { huellaDeTelefono, schema } from "@tonala/shared/database";

import { getDatabaseClient } from "@/lib/db-client";
import { procesarMensajeEntranteWhatsapp } from "@/lib/whatsapp-bot-servicio";
import { esPeticionInternaWhatsapp } from "@/lib/whatsapp-interno-auth";
import { telefonoNacional10, variantesDeTelefono } from "@/lib/whatsapp-dominio";

const esquema = z.object({
  fromPhone: z.string().min(10).max(30),
  text: z.string().max(4000).default(""),
  providerMessageId: z.string().max(200).optional(),
  messageType: z.enum(["text", "audio", "image", "document", "location", "interactive"]).optional(),
  mediaFileName: z.string().max(200).optional(),
  mediaSizeBytes: z.number().int().positive().max(20_000_000).optional(),
  mediaBase64: z.string().max(15_000_000).optional(),
  mediaMimeType: z.string().max(80).optional(),
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional(),
  accountId: z.string().uuid().optional()
});

export async function POST(request: Request) {
  if (!esPeticionInternaWhatsapp(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ error: "json_invalido" }, { status: 400 });
  }
  const parsed = esquema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ error: "datos_invalidos" }, { status: 400 });
  }

  // Si llegó una foto de un integrante verificado del equipo, se registra en `uploaded_files`
  // para que las validaciones de adjuntos (`motivoSiAdjuntosAjenos`) la reconozcan como suya.
  if (parsed.data.mediaFileName && parsed.data.messageType === "image") {
    const tel10 = telefonoNacional10(parsed.data.fromPhone);
    const huellas = tel10 ? variantesDeTelefono(tel10).map((v) => huellaDeTelefono(v)).filter((h): h is string => Boolean(h)) : [];
    if (huellas.length > 0) {
      const db = getDatabaseClient();
      const [u] = await db
        .select({ id: schema.userProfiles.id })
        .from(schema.userProfiles)
        .where(and(eq(schema.userProfiles.status, "active"), inArray(schema.userProfiles.whatsappVerifiedPhoneHash, huellas)))
        .limit(1);
      if (u) {
        await db
          .insert(schema.uploadedFiles)
          .values({
            fileName: parsed.data.mediaFileName,
            uploadedByUserId: u.id,
            mediaType: "image",
            sizeBytes: parsed.data.mediaSizeBytes ?? 1024
          })
          .onConflictDoNothing();
      }
    }
  }

  const res = await procesarMensajeEntranteWhatsapp(parsed.data);
  return NextResponse.json(res);
}
