import { NextResponse } from "next/server";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { estadoWhatsappDeCiudadano } from "@/lib/whatsapp-servicio";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  const { id } = await ctx.params;
  const estado = await estadoWhatsappDeCiudadano(alcance, id);
  if (!estado) return NextResponse.json({ code: "not_found", message: "Ciudadano no encontrado." }, { status: 404 });
  return NextResponse.json(estado, { headers: { "Cache-Control": "no-store" } });
}
