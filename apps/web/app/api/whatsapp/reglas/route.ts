import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { actualizarReglaWhatsapp, crearReglaWhatsapp, listarReglasWhatsapp } from "@/lib/whatsapp-servicio";

// Aquí solo se revisa la forma: la hora (8 a 20), que la fecha exista y los marcadores del mensaje los
// revisa el servicio, que responde con un mensaje claro de qué corregir.
const esquemaCrear = z.object({
  kind: z.enum(["cumpleanos", "fecha_conmemorativa", "agenda_diaria", "incidencias_rezagadas", "stock_bajo"]),
  name: z.string().max(400),
  messageTemplate: z.string().max(4000),
  month: z.number().int().nullish(),
  day: z.number().int().nullish(),
  sendHour: z.number().int().default(9),
  enabled: z.boolean().default(true)
});

const esquemaEditar = z.object({
  // Un id mal formado responde 404 en el servicio, como uno que no existe.
  id: z.string().max(100),
  enabled: z.boolean().optional(),
  name: z.string().max(400).optional(),
  messageTemplate: z.string().max(4000).optional(),
  sendHour: z.number().int().optional(),
  day: z.number().int().nullish(),
  month: z.number().int().nullish()
});

const soloAdministracion = () =>
  NextResponse.json({ code: "forbidden", message: "Solo administración puede ver y cambiar los mensajes automáticos." }, { status: 403 });

async function leerCuerpo(request: Request): Promise<{ ok: true; cuerpo: unknown } | { ok: false }> {
  try {
    return { ok: true, cuerpo: await request.json() };
  } catch {
    return { ok: false };
  }
}

const cuerpoInvalido = () => NextResponse.json({ code: "json_invalido", message: "No pudimos leer los datos enviados." }, { status: 400 });

export async function GET() {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin) return soloAdministracion();
  const items = await listarReglasWhatsapp(alcance);
  return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin) return soloAdministracion();

  const leido = await leerCuerpo(request);
  if (!leido.ok) return cuerpoInvalido();
  const parsed = esquemaCrear.safeParse(leido.cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Revisa el nombre, la fecha, la hora y el mensaje de la regla." }, { status: 400 });
  }
  const r = await crearReglaWhatsapp(actor, alcance, parsed.data);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  // La misma regla mandada otra vez (se perdió la respuesta): 200 con la que ya existía.
  return NextResponse.json(r, { status: r.repetida ? 200 : 201 });
}

export async function PATCH(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin) return soloAdministracion();

  const leido = await leerCuerpo(request);
  if (!leido.ok) return cuerpoInvalido();
  const parsed = esquemaEditar.safeParse(leido.cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Revisa el nombre, la fecha, la hora y el mensaje de la regla." }, { status: 400 });
  }
  const { id, ...cambios } = parsed.data;
  const r = await actualizarReglaWhatsapp(actor, alcance, id, cambios);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r);
}
