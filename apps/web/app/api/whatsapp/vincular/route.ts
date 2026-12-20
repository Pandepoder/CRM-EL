import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import {
  actualizarPreferenciasWhatsapp,
  desvincularWhatsappDeUsuario,
  generarCodigoVinculacion,
  obtenerEstadoWhatsappDeUsuario
} from "@/lib/whatsapp-servicio";

const esquemaPrefs = z.object({
  incidenciasPorAceptar: z.boolean().optional(),
  emergencias: z.boolean().optional(),
  solicitudesBrigada: z.boolean().optional(),
  agendaDiaria: z.boolean().optional(),
  stockBajo: z.boolean().optional(),
  problemasReportados: z.boolean().optional(),
  mensajesUrgentes: z.boolean().optional(),
  silencioInicio: z.number().int().min(0).max(23).optional(),
  silencioFin: z.number().int().min(0).max(23).optional()
});

export async function GET() {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const estado = await obtenerEstadoWhatsappDeUsuario(actor.actorId);
  return NextResponse.json(estado, { headers: { "Cache-Control": "no-store" } });
}

export async function POST() {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const generado = await generarCodigoVinculacion(actor);
  return NextResponse.json(generado, { status: 201 });
}

export async function PATCH(request: Request) {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ code: "json_invalido", message: "Cuerpo JSON inválido." }, { status: 400 });
  }
  const parsed = esquemaPrefs.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Preferencias de alertas inválidas." }, { status: 400 });
  }
  const preferencias = await actualizarPreferenciasWhatsapp(actor.actorId, parsed.data);
  return NextResponse.json({ ok: true, preferencias });
}

export async function DELETE() {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  await desvincularWhatsappDeUsuario(actor);
  return NextResponse.json({ ok: true });
}
