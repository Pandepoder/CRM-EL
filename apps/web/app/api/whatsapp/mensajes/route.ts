import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { enviarMensajeManualWhatsapp } from "@/lib/whatsapp-servicio";

const esquema = z.object({
  conversationId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  texto: z.string().trim().min(1, "Escribe un mensaje.").max(2000, "El mensaje es demasiado largo."),
  clientRequestId: z.string().uuid().optional()
});

export async function POST(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin && !alcance.isLeader && alcance.roleKey !== "direction" && alcance.roleKey !== "territorial_coordinator") {
    return NextResponse.json({ code: "forbidden", message: "Tu rol no puede enviar mensajes desde el panel de WhatsApp." }, { status: 403 });
  }

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "Cuerpo JSON inválido." }, { status: 400 });
  }

  const parsed = esquema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json(
      { code: "datos_invalidos", message: parsed.error.issues[0]?.message || "Revisa los datos del mensaje." },
      { status: 400 }
    );
  }

  const r = await enviarMensajeManualWhatsapp(actor, alcance, parsed.data);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r, { status: 201 });
}
