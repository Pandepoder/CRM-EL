import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { consultarConversacionesWhatsapp } from "@/lib/whatsapp-servicio";

const esquema = z.object({
  q: z.string().trim().max(120).optional(),
  soloNoLeidas: z.boolean().optional(),
  tipo: z.enum(["todos", "ciudadano", "equipo"]).optional()
});

export async function POST(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin && !alcance.isLeader && alcance.roleKey !== "direction" && alcance.roleKey !== "territorial_coordinator") {
    return NextResponse.json({ code: "forbidden", message: "Tu rol no puede abrir la bandeja de WhatsApp." }, { status: 403 });
  }

  let cuerpo: unknown = {};
  try {
    cuerpo = await request.json();
  } catch {
    cuerpo = {};
  }
  const parsed = esquema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Filtros inválidos." }, { status: 400 });
  }

  const items = await consultarConversacionesWhatsapp(alcance, parsed.data);
  return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
}
