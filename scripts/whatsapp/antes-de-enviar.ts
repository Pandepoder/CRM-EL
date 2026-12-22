import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";

import { huellaDeTelefono, schema, type Database } from "../../packages/shared/database/index.js";

/**
 * La última revisión del worker antes de mandar un mensaje automático a un ciudadano (`scripts/whatsapp/
 * worker.ts`). Entre que se encola y que sale pueden pasar días (la línea manda unos 150 por día), y en
 * ese tiempo la ficha pudo darse de baja del padrón o alguien con ese teléfono pudo responder BAJA.
 *
 * Vive aparte del worker para poder probarla (el worker arranca la conexión en cuanto se importa).
 */

/** Por qué se canceló, en `whatsapp_outbound_queue.last_error`. Reanudar una campaña no revive estos. */
export const MOTIVO_FICHA_INACTIVA = "La ficha del ciudadano ya no está activa.";
export const MOTIVO_TELEFONO_CON_BAJA = "El destinatario pidió la baja.";

/**
 * Las formas en que pudo guardarse un teléfono en `contacts.phone_hash`: 10 dígitos, con 52 o con 521.
 * Es la misma lista que `variantesDeTelefono` (`apps/web/src/lib/whatsapp-dominio.ts`); el worker no
 * importa código de la aplicación web.
 */
function variantesDelTelefono(telefono: string): string[] {
  const digitos = telefono.replace(/\D/g, "");
  const base =
    digitos.length === 13 && digitos.startsWith("521")
      ? digitos.slice(3)
      : digitos.length === 12 && digitos.startsWith("52")
        ? digitos.slice(2)
        : digitos;
  return base.length === 10 ? [base, `52${base}`, `521${base}`] : base ? [base] : [];
}

export type MensajePorEnviar = {
  priority: number;
  contactId: string | null;
  /** El teléfono ya descifrado. */
  telefono: string;
  recipientPhoneHash: string;
};

/**
 * `null` si el mensaje puede salir; si no, el motivo para cancelarlo. Solo revisa lo automático dirigido a
 * un ciudadano (prioridad 3 a 5 con ficha): las respuestas a quien escribe (2) y las emergencias (1)
 * siempre salen, y los avisos al equipo dependen de las preferencias de cada cuenta.
 */
export async function motivoParaNoEnviar(db: Database, mensaje: MensajePorEnviar): Promise<string | null> {
  if (mensaje.priority <= 2 || !mensaje.contactId) return null;
  const c = schema.contacts;
  const huellas = [
    ...new Set([mensaje.recipientPhoneHash, ...variantesDelTelefono(mensaje.telefono).map((v) => huellaDeTelefono(v))])
  ].filter((h): h is string => Boolean(h));

  const fichas = await db
    .select({ id: c.id, status: c.status })
    .from(c)
    .where(
      or(
        // Su ficha ya no está activa o pidió la baja…
        and(eq(c.id, mensaje.contactId), or(ne(c.status, "active"), isNotNull(c.whatsappOptOutAt))),
        // …u otra ficha con el mismo teléfono (la familia que comparte celular) pidió la baja.
        and(inArray(c.phoneHash, huellas), isNotNull(c.whatsappOptOutAt))
      )
    )
    .limit(5);
  if (!fichas.length) return null;
  const propia = fichas.find((f) => f.id === mensaje.contactId);
  return propia && propia.status !== "active" ? MOTIVO_FICHA_INACTIVA : MOTIVO_TELEFONO_CON_BAJA;
}
