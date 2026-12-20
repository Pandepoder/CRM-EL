import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { procesarMensajeEntranteWhatsapp } from "@/lib/whatsapp-bot-servicio";

const esquema = z.object({
  telefono: z.string().trim().min(10).max(20),
  texto: z.string().trim().min(1).max(2000),
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional()
});

/**
 * Simulador interno para administración: permite probar el bot, los comandos y la interpretación IA
 * de extremo a extremo desde `/whatsapp` antes o después de escanear el QR.
 */
export async function POST(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin) {
    return NextResponse.json({ code: "forbidden", message: "Solo administración puede usar el simulador." }, { status: 403 });
  }

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "Cuerpo JSON inválido." }, { status: 400 });
  }
  const parsed = esquema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Escribe un teléfono (10 dígitos) y un mensaje." }, { status: 400 });
  }

  const r = await procesarMensajeEntranteWhatsapp({
    fromPhone: parsed.data.telefono,
    text: parsed.data.texto,
    latitude: parsed.data.latitude,
    longitude: parsed.data.longitude,
    modoSimulacion: true
  });
  return NextResponse.json(r);
}
