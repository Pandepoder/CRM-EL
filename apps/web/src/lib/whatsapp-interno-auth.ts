import crypto from "node:crypto";

/**
 * Secreto derivado de `DATABASE_ENCRYPTION_KEY` para la comunicación interna entre
 * `whatsapp-worker` y la aplicación web (`POST /api/whatsapp/interno/*`).
 * Nunca requiere una variable extra que el operador pueda olvidar configurar.
 */
export function secretoInternoWhatsapp(): string {
  const base = process.env.DATABASE_ENCRYPTION_KEY || "";
  if (base.length < 32) {
    throw new Error("DATABASE_ENCRYPTION_KEY inválida para comunicación interna de WhatsApp.");
  }
  return crypto.createHmac("sha256", base).update("jalisco-os:whatsapp-worker:v1").digest("hex");
}

export function esPeticionInternaWhatsapp(request: Request): boolean {
  const recibido = request.headers.get("x-whatsapp-internal-secret");
  if (!recibido) return false;
  try {
    const esperado = secretoInternoWhatsapp();
    const a = Buffer.from(recibido);
    const b = Buffer.from(esperado);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
