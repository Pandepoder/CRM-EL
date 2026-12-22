import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { aprobarYEncolarCampana, editarCampanaWhatsapp, pausarOCancelarCampana } from "@/lib/whatsapp-servicio";

const esquema = z.discriminatedUnion("accion", [
  z.object({ accion: z.literal("aprobar") }),
  z.object({ accion: z.literal("pausar") }),
  z.object({ accion: z.literal("cancelar") }),
  // Corregir el nombre o el texto: solo en borrador o pausada (el servicio responde 409 si no).
  z.object({
    accion: z.literal("editar"),
    name: z.string().max(400).optional(),
    messageTemplate: z.string().max(4000).optional()
  })
]);

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin) {
    return NextResponse.json({ code: "forbidden", message: "Solo administración puede manejar campañas." }, { status: 403 });
  }

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "No pudimos leer los datos enviados." }, { status: 400 });
  }
  const parsed = esquema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Acción no válida." }, { status: 400 });
  }

  const { id } = await ctx.params;
  const datos = parsed.data;
  const r =
    datos.accion === "aprobar"
      ? await aprobarYEncolarCampana(actor, alcance, id)
      : datos.accion === "editar"
        ? await editarCampanaWhatsapp(actor, alcance, id, { name: datos.name, messageTemplate: datos.messageTemplate })
        : await pausarOCancelarCampana(actor, alcance, id, datos.accion === "pausar" ? "pausada" : "cancelada");

  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r);
}
