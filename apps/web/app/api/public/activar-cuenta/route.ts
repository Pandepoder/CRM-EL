import { NextResponse } from "next/server";
import { z } from "zod";

import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { activarCuentaConToken } from "@/lib/whatsapp-servicio";

const esquema = z.object({
  token: z.string().trim().min(16).max(200),
  password: z.string().min(6, "La contraseña debe tener al menos 6 caracteres.").max(200)
});

export async function POST(request: Request) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  const rl = checkRateLimit(`activar-cuenta:${ip}`, 20, 60 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl);

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  }
  const parsed = esquema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Revisa el enlace y la nueva contraseña." },
      { status: 400 }
    );
  }

  const r = await activarCuentaConToken(parsed.data.token, parsed.data.password);
  if (!r.ok) return NextResponse.json({ error: r.message, code: r.code }, { status: r.status });
  return NextResponse.json({
    ok: true,
    email: r.email,
    displayName: r.displayName,
    mensaje: "¡Listo! Tu contraseña quedó guardada. Ya puedes iniciar sesión."
  });
}
