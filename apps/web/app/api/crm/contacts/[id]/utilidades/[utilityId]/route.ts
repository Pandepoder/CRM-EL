import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { registrarError } from "@/lib/registro";
import { ESTADOS_UTILIDAD } from "@/lib/utilidades-ciudadano";
import { actualizarUtilidadDeContacto } from "@/lib/utilidades-ciudadano-servicio";

const numeroOpcional = z.preprocess(
  (v) => (v === "" ? null : typeof v === "string" ? Number(v) : v),
  z.number().nullish()
);

const enteroOpcional = z.preprocess(
  (v) => (v === "" ? null : typeof v === "string" ? Number(v) : v),
  z.number().int().nullish()
);

const esquemaEdicion = z.object({
  itemName: z.string().trim().min(1).max(300).optional(),
  quantity: enteroOpcional.optional(),
  folio: z.string().trim().max(60).nullish(),
  requestedAt: z.string().trim().max(40).nullish(),
  totalCost: numeroOpcional.optional(),
  advanceAmount: numeroOpcional.optional(),
  deliveryStatus: z.enum(ESTADOS_UTILIDAD).optional(),
  notes: z.string().trim().max(1000).nullish()
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; utilityId: string }> }
) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const { id, utilityId } = await params;

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "El cuerpo de la petición no es JSON válido." }, { status: 400 });
  }

  const parsed = esquemaEdicion.safeParse(cuerpo);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ code: "datos_invalidos", message: issue?.message ?? "Datos no válidos." }, { status: 400 });
  }

  try {
    const r = await actualizarUtilidadDeContacto(actor, id, utilityId, parsed.data);
    if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
    return NextResponse.json(r.datos);
  } catch (error) {
    registrarError("Error in PATCH /api/crm/contacts/[id]/utilidades/[utilityId]", error);
    return NextResponse.json({ code: "internal_error", message: "No se pudo actualizar la utilidad." }, { status: 500 });
  }
}
