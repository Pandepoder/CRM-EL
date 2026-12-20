import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { registrarError } from "@/lib/registro";
import { ESTADOS_UTILIDAD } from "@/lib/utilidades-ciudadano";
import { listarUtilidadesDeContacto, registrarUtilidadDeContacto } from "@/lib/utilidades-ciudadano-servicio";

const numeroOpcional = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? null : typeof v === "string" ? Number(v) : v),
  z.number().nullish()
);

const enteroOpcional = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? null : typeof v === "string" ? Number(v) : v),
  z.number().int().nullish()
);

const esquemaAlta = z.object({
  itemName: z.string().trim().min(1, "Escribe qué utilidad o apoyo se registró.").max(300),
  quantity: enteroOpcional,
  folio: z.string().trim().max(60).nullish(),
  requestedAt: z.string().trim().max(40).nullish(),
  totalCost: numeroOpcional,
  advanceAmount: numeroOpcional,
  deliveryStatus: z.enum(ESTADOS_UTILIDAD).optional(),
  notes: z.string().trim().max(1000).nullish(),
  clientRequestId: z.string().uuid().optional()
});

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const { id } = await params;

  try {
    const r = await listarUtilidadesDeContacto(actor, id);
    if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
    return NextResponse.json(r.datos);
  } catch (error) {
    registrarError("Error in GET /api/crm/contacts/[id]/utilidades", error);
    return NextResponse.json({ code: "internal_error", message: "No se pudieron consultar las utilidades." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const { id } = await params;

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "El cuerpo de la petición no es JSON válido." }, { status: 400 });
  }

  const parsed = esquemaAlta.safeParse(cuerpo);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ code: "datos_invalidos", message: issue?.message ?? "Datos no válidos." }, { status: 400 });
  }

  try {
    const r = await registrarUtilidadDeContacto(actor, id, parsed.data);
    if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
    return NextResponse.json(r.datos, { status: r.datos.repetida ? 200 : 201 });
  } catch (error) {
    registrarError("Error in POST /api/crm/contacts/[id]/utilidades", error);
    return NextResponse.json({ code: "internal_error", message: "No se pudo registrar la utilidad." }, { status: 500 });
  }
}
