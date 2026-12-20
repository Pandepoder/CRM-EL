import { NextResponse } from "next/server";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { crearCampanaWhatsapp, listarCampanasWhatsapp, previsualizarSegmentoCampana } from "@/lib/whatsapp-servicio";

const esquemaFiltros = z.object({
  municipio: z.string().trim().max(100).optional(),
  militancia: z.string().trim().max(40).optional(),
  soloConOptIn: z.boolean().optional(),
  seccion: z.number().int().positive().optional()
});

const esquemaPost = z.object({
  previewOnly: z.boolean().optional(),
  name: z.string().trim().max(120).optional(),
  kind: z.enum(["difusion", "conmemorativo", "cumpleanos", "alerta"]).default("conmemorativo"),
  messageTemplate: z.string().trim().max(1800).optional(),
  segmentFilters: esquemaFiltros.default({}),
  clientRequestId: z.string().uuid().optional()
});

export async function GET() {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!alcance.isAdmin) {
    return NextResponse.json({ code: "forbidden", message: "Solo administración puede ver campañas." }, { status: 403 });
  }
  const items = await listarCampanasWhatsapp(alcance);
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
  const parsed = esquemaPost.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Revisa los datos de la campaña." }, { status: 400 });
  }

  if (parsed.data.previewOnly) {
    const prev = await previsualizarSegmentoCampana(alcance, parsed.data.segmentFilters);
    if (!prev.ok) return NextResponse.json({ code: prev.code, message: prev.message }, { status: prev.status });
    return NextResponse.json(prev);
  }

  const r = await crearCampanaWhatsapp(actor, alcance, {
    name: parsed.data.name ?? "",
    kind: parsed.data.kind,
    messageTemplate: parsed.data.messageTemplate ?? "",
    segmentFilters: parsed.data.segmentFilters,
    clientRequestId: parsed.data.clientRequestId
  });
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json(r, { status: r.repetida ? 200 : 201 });
}
