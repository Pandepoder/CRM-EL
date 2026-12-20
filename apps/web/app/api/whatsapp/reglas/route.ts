import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { actualizarReglaWhatsapp, crearReglaWhatsapp, listarReglasWhatsapp } from "@/lib/whatsapp-servicio";

const esquemaCrear = z.object({
  kind: z.enum(["cumpleanos", "fecha_conmemorativa", "agenda_diaria", "incidencias_rezagadas", "stock_bajo"]),
  name: z.string().trim().min(2).max(120),
  messageTemplate: z.string().trim().min(5).max(1800),
  month: z.number().int().min(1).max(12).nullish(),
  day: z.number().int().min(1).max(31).nullish(),
  sendHour: z.number().int().min(0).max(23).default(9),
  enabled: z.boolean().default(true)
});

const esquemaEditar = z.object({
  id: z.string().uuid(),
  enabled: z.boolean().optional(),
  messageTemplate: z.string().trim().min(5).max(1800).optional(),
  sendHour: z.number().int().min(0).max(23).optional()
});

export async function GET() {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin) {
    return NextResponse.json({ code: "forbidden", message: "Solo administración puede ver las reglas automáticas." }, { status: 403 });
  }
  const items = await listarReglasWhatsapp(alcance);
  return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "Cuerpo JSON inválido." }, { status: 400 });
  }
  const parsed = esquemaCrear.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Revisa el nombre, la fecha y el mensaje de la regla." }, { status: 400 });
  }
  const r = await crearReglaWhatsapp(actor, alcance, parsed.data);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r, { status: 201 });
}

export async function PATCH(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "Cuerpo JSON inválido." }, { status: 400 });
  }
  const parsed = esquemaEditar.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Datos inválidos para actualizar la regla." }, { status: 400 });
  }
  const { id, ...cambios } = parsed.data;
  const r = await actualizarReglaWhatsapp(actor, alcance, id, cambios);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r);
}
