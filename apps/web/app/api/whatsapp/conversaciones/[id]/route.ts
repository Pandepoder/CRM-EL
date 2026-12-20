import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { alternarPausaIA, obtenerHiloWhatsapp } from "@/lib/whatsapp-servicio";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin && !alcance.isLeader && alcance.roleKey !== "direction" && alcance.roleKey !== "territorial_coordinator") {
    return NextResponse.json({ code: "forbidden", message: "Tu rol no puede abrir conversaciones de WhatsApp." }, { status: 403 });
  }

  const { id } = await ctx.params;
  const r = await obtenerHiloWhatsapp(actor, alcance, id);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
}

const esquemaPatch = z.object({
  aiPaused: z.boolean()
});

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin && !alcance.isLeader && alcance.roleKey !== "direction" && alcance.roleKey !== "territorial_coordinator") {
    return NextResponse.json({ code: "forbidden", message: "Tu rol no puede modificar conversaciones de WhatsApp." }, { status: 403 });
  }

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "Cuerpo JSON inválido." }, { status: 400 });
  }
  const parsed = esquemaPatch.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Indica si pausar o reanudar el asistente." }, { status: 400 });
  }

  const { id } = await ctx.params;
  const r = await alternarPausaIA(alcance, id, parsed.data.aiPaused);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r);
}
