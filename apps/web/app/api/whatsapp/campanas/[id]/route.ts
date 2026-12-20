import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { aprobarYEncolarCampana, pausarOCancelarCampana } from "@/lib/whatsapp-servicio";

const esquema = z.object({
  accion: z.enum(["aprobar", "pausar", "cancelar"])
});

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "Cuerpo JSON inválido." }, { status: 400 });
  }
  const parsed = esquema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Acción no válida." }, { status: 400 });
  }

  const { id } = await ctx.params;
  const r =
    parsed.data.accion === "aprobar"
      ? await aprobarYEncolarCampana(actor, alcance, id)
      : await pausarOCancelarCampana(actor, alcance, id, parsed.data.accion === "pausar" ? "pausada" : "cancelada");

  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r);
}
