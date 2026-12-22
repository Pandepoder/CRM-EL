import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { z } from "zod";

import { actorFromSession, unauthorized } from "@/lib/api-helpers";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { obtenerResumenCuentaWhatsapp, ordenarComandoCuentaWhatsapp } from "@/lib/whatsapp-servicio";

const esquemaComando = z.object({
  command: z.enum(["connect", "disconnect", "reset_auth"]).optional(),
  dailyLimit: z.number().int().min(10).max(50_000).optional()
});

export async function GET() {
  const actor = await actorFromSession();
  if (!actor) return unauthorized();
  const alcance = await resolveUserNetworkScope(actor.actorId);
  // Una sola línea para los 125 municipios: el QR y los envíos de todo el estado, solo el maestro.
  if (!alcance.isMaster) {
    return NextResponse.json({ code: "forbidden", message: "Solo el administrador maestro ve la conexión de WhatsApp." }, { status: 403 });
  }
  const resumen = await obtenerResumenCuentaWhatsapp(alcance);
  if (!resumen) return NextResponse.json({ code: "not_found", message: "Cuenta no disponible." }, { status: 404 });

  let qrDataUrl: string | null = null;
  if (resumen.qrText) {
    try {
      qrDataUrl = await QRCode.toDataURL(resumen.qrText, { width: 280, margin: 2 });
    } catch {
      qrDataUrl = null;
    }
  }

  return NextResponse.json({ ...resumen, qrDataUrl }, { headers: { "Cache-Control": "no-store" } });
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

  const parsed = esquemaComando.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ code: "datos_invalidos", message: "Revisa la acción o el límite diario." }, { status: 400 });
  }

  const r = await ordenarComandoCuentaWhatsapp(actor, alcance, parsed.data);
  if (!r.ok) return NextResponse.json({ code: r.code, message: r.message }, { status: r.status });
  return NextResponse.json({ ok: true });
}
