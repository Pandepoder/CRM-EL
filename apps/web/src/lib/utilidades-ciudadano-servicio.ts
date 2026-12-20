import { and, desc, eq, sql } from "drizzle-orm";

import { Permission, requirePermission, type ActorContext } from "@tonala/shared/auth";
import { schema } from "@tonala/shared/database";

import { permissionChecker } from "@/lib/api-helpers";
import { veCiudadano } from "@/lib/contact-visibility";
import { getDatabaseClient } from "@/lib/db-client";
import { crearUnaSolaVez } from "@/lib/idempotencia";
import { esUuid } from "@/lib/ids";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import {
  ESTADOS_UTILIDAD,
  SUGERENCIAS_DE_UTILIDAD,
  type EstadoUtilidad,
  type UtilidadDelCiudadano,
  type UtilidadPreparada
} from "@/lib/utilidades-ciudadano";

/**
 * Servicio de utilidades y apoyos ligados a cada ciudadano (`contact_utilities`).
 *
 * - **Ver:** cualquiera que pueda ver la ficha del ciudadano (`veCiudadano`); fuera de alcance o UUID
 *   mal formado responde 404.
 * - **Registrar / actualizar:** quien puede registrar o corregir ciudadanos (`Permission.ContactsCreate`:
 *   administración, dirección, líder y capturista), siempre sobre ciudadanos de su alcance.
 * - **Auditoría:** solo registra metadatos del objeto (`itemName`, `quantity`, `deliveryStatus`, `source`),
 *   nunca notas cifradas ni datos personales.
 */

export type EntradaUtilidad = {
  itemName: string;
  quantity?: number | null | undefined;
  folio?: string | null | undefined;
  requestedAt?: string | null | undefined;
  totalCost?: number | null | undefined;
  advanceAmount?: number | null | undefined;
  deliveryStatus?: EstadoUtilidad | undefined;
  notes?: string | null | undefined;
  clientRequestId?: string | undefined;
};

export type CambiosUtilidad = {
  itemName?: string | undefined;
  quantity?: number | null | undefined;
  folio?: string | null | undefined;
  requestedAt?: string | null | undefined;
  totalCost?: number | null | undefined;
  advanceAmount?: number | null | undefined;
  deliveryStatus?: EstadoUtilidad | undefined;
  notes?: string | null | undefined;
};

export type ResultadoUtilidades<T> =
  | { ok: true; datos: T }
  | { ok: false; status: number; code: string; message: string };

const NO_ENCONTRADO = {
  ok: false as const,
  status: 404,
  code: "not_found",
  message: "El ciudadano no fue encontrado o no pertenece a tu estructura."
};

function fechaOpcional(texto: string | null | undefined): Date | null | "invalida" {
  if (!texto) return null;
  const limpio = texto.trim();
  if (!limpio) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(limpio) ? `${limpio}T12:00:00Z` : limpio);
  return Number.isNaN(d.getTime()) ? "invalida" : d;
}

function aEstadoValido(estado: string): EstadoUtilidad {
  return (ESTADOS_UTILIDAD as readonly string[]).includes(estado) ? (estado as EstadoUtilidad) : "pendiente";
}

function mapearFila(f: {
  id: string;
  contactId: string;
  itemName: string;
  quantity: number | null;
  folio: string | null;
  requestedAt: Date | null;
  totalCost: number | null;
  advanceAmount: number | null;
  deliveryStatus: string;
  notes: string | null;
  source: string;
  sourceSheet: string | null;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}): UtilidadDelCiudadano {
  return {
    id: f.id,
    contactId: f.contactId,
    itemName: f.itemName,
    quantity: f.quantity,
    folio: f.folio,
    requestedAt: f.requestedAt ? f.requestedAt.toISOString() : null,
    totalCost: f.totalCost,
    advanceAmount: f.advanceAmount,
    deliveryStatus: aEstadoValido(f.deliveryStatus),
    notes: f.notes,
    source: f.source === "importacion" ? "importacion" : "manual",
    sourceSheet: f.sourceSheet,
    createdByName: f.createdByName || "Integrante",
    createdAt: f.createdAt.toISOString(),
    updatedAt: f.updatedAt.toISOString()
  };
}

export async function listarUtilidadesDeContacto(
  actor: ActorContext,
  contactId: string
): Promise<ResultadoUtilidades<{ utilidades: UtilidadDelCiudadano[]; sugerencias: string[] }>> {
  if (!esUuid(contactId)) return NO_ENCONTRADO;
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!(await veCiudadano(alcance, contactId))) return NO_ENCONTRADO;

  const db = getDatabaseClient();
  const u = schema.contactUtilities;
  const filas = await db
    .select({
      id: u.id,
      contactId: u.contactId,
      itemName: u.itemName,
      quantity: u.quantity,
      folio: u.folio,
      requestedAt: u.requestedAt,
      totalCost: u.totalCost,
      advanceAmount: u.advanceAmount,
      deliveryStatus: u.deliveryStatus,
      notes: u.notes,
      source: u.source,
      sourceSheet: u.sourceSheet,
      createdByName: schema.userProfiles.displayName,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt
    })
    .from(u)
    .leftJoin(schema.userProfiles, eq(u.createdByUserId, schema.userProfiles.id))
    .where(eq(u.contactId, contactId))
    .orderBy(desc(u.createdAt));

  // Objetos usados anteriormente en el CRM para ofrecerlos como sugerencia junto al catálogo base.
  const existentes = await db
    .selectDistinct({ itemName: u.itemName })
    .from(u)
    .orderBy(u.itemName)
    .limit(40);

  const vistas = new Set<string>();
  const sugerencias: string[] = [];
  for (const nombre of [...SUGERENCIAS_DE_UTILIDAD, ...existentes.map((e) => e.itemName)]) {
    const limpio = nombre.trim();
    const clave = limpio.toLowerCase();
    if (!limpio || vistas.has(clave)) continue;
    vistas.add(clave);
    sugerencias.push(limpio);
  }

  return { ok: true, datos: { utilidades: filas.map(mapearFila), sugerencias } };
}

export async function registrarUtilidadDeContacto(
  actor: ActorContext,
  contactId: string,
  entrada: EntradaUtilidad
): Promise<ResultadoUtilidades<{ utilidad: UtilidadDelCiudadano; repetida: boolean }>> {
  if (!requirePermission(actor, Permission.ContactsCreate, permissionChecker).ok) {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Tu rol no registra utilidades o apoyos. Si hace falta, avisa a quien lidera tu brigada."
    };
  }
  if (!esUuid(contactId)) return NO_ENCONTRADO;
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!(await veCiudadano(alcance, contactId))) return NO_ENCONTRADO;

  const itemName = entrada.itemName.trim();
  if (!itemName) return { ok: false, status: 400, code: "objeto_requerido", message: "Escribe qué utilidad o apoyo se registró." };
  if (itemName.length > 300) return { ok: false, status: 400, code: "objeto_largo", message: "El nombre del objeto puede tener hasta 300 letras." };
  if (entrada.quantity !== undefined && entrada.quantity !== null && (!Number.isInteger(entrada.quantity) || entrada.quantity <= 0 || entrada.quantity > 100_000)) {
    return { ok: false, status: 400, code: "cantidad_invalida", message: "La cantidad debe ser un número entero mayor que cero." };
  }
  if (entrada.totalCost !== undefined && entrada.totalCost !== null && (!Number.isFinite(entrada.totalCost) || entrada.totalCost < 0)) {
    return { ok: false, status: 400, code: "costo_invalido", message: "El costo no puede ser negativo." };
  }
  if (entrada.advanceAmount !== undefined && entrada.advanceAmount !== null && (!Number.isFinite(entrada.advanceAmount) || entrada.advanceAmount < 0)) {
    return { ok: false, status: 400, code: "anticipo_invalido", message: "El anticipo no puede ser negativo." };
  }
  const deliveryStatus = entrada.deliveryStatus ?? "pendiente";
  if (!(ESTADOS_UTILIDAD as readonly string[]).includes(deliveryStatus)) {
    return { ok: false, status: 400, code: "estado_invalido", message: "Elige un estado de entrega válido." };
  }
  const requestedAt = fechaOpcional(entrada.requestedAt);
  if (requestedAt === "invalida") {
    return { ok: false, status: 400, code: "fecha_invalida", message: "La fecha del pedido no es válida." };
  }

  const db = getDatabaseClient();
  const u = schema.contactUtilities;

  const buscar = async (clave: string) =>
    (
      await db
        .select({
          id: u.id,
          contactId: u.contactId,
          itemName: u.itemName,
          quantity: u.quantity,
          folio: u.folio,
          requestedAt: u.requestedAt,
          totalCost: u.totalCost,
          advanceAmount: u.advanceAmount,
          deliveryStatus: u.deliveryStatus,
          notes: u.notes,
          source: u.source,
          sourceSheet: u.sourceSheet,
          createdByUserId: u.createdByUserId,
          createdByName: schema.userProfiles.displayName,
          createdAt: u.createdAt,
          updatedAt: u.updatedAt
        })
        .from(u)
        .leftJoin(schema.userProfiles, eq(u.createdByUserId, schema.userProfiles.id))
        .where(eq(u.clientRequestId, clave))
        .limit(1)
    )[0];

  const r = await crearUnaSolaVez({
    clave: entrada.clientRequestId,
    indice: "contact_utilities_client_request_idx",
    buscar,
    creadaPor: (f) => f.createdByUserId,
    quien: actor.actorId,
    crear: async () =>
      db.transaction(async (tx) => {
        const ahora = new Date();
        const [creada] = await tx
          .insert(u)
          .values({
            contactId,
            itemName,
            quantity: entrada.quantity ?? null,
            folio: entrada.folio?.trim().slice(0, 60) || null,
            requestedAt,
            totalCost: entrada.totalCost ?? null,
            advanceAmount: entrada.advanceAmount ?? null,
            deliveryStatus,
            notes: entrada.notes?.trim().slice(0, 1000) || null,
            source: "manual",
            sourceSheet: null,
            createdByUserId: actor.actorId,
            clientRequestId: entrada.clientRequestId ?? null,
            createdAt: ahora,
            updatedAt: ahora
          })
          .returning();

        await tx.insert(schema.auditLogs).values({
          actorUserId: actor.actorId,
          action: "contacts.utility_create",
          entityType: "contact_utility",
          entityId: creada!.id,
          correlationId: actor.correlationId,
          beforeData: null,
          afterData: {
            contactId,
            itemName,
            quantity: creada!.quantity,
            deliveryStatus,
            source: "manual"
          }
        });

        const [autor] = await tx
          .select({ displayName: schema.userProfiles.displayName })
          .from(schema.userProfiles)
          .where(eq(schema.userProfiles.id, actor.actorId))
          .limit(1);

        return { ...creada!, createdByName: autor?.displayName ?? "Integrante" };
      })
  });

  if (!r.ok) {
    return { ok: false, status: 409, code: "solicitud_repetida", message: "Esta solicitud ya se usó." };
  }
  return { ok: true, datos: { utilidad: mapearFila(r.fila), repetida: r.repetida } };
}

export async function actualizarUtilidadDeContacto(
  actor: ActorContext,
  contactId: string,
  utilityId: string,
  cambios: CambiosUtilidad
): Promise<ResultadoUtilidades<{ utilidad: UtilidadDelCiudadano }>> {
  if (!requirePermission(actor, Permission.ContactsCreate, permissionChecker).ok) {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Tu rol no actualiza utilidades o apoyos."
    };
  }
  if (!esUuid(contactId) || !esUuid(utilityId)) return NO_ENCONTRADO;
  const alcance = await resolveUserNetworkScope(actor.actorId);
  if (!(await veCiudadano(alcance, contactId))) return NO_ENCONTRADO;

  const db = getDatabaseClient();
  const u = schema.contactUtilities;
  const [actual] = await db
    .select()
    .from(u)
    .where(and(eq(u.id, utilityId), eq(u.contactId, contactId)))
    .limit(1);
  if (!actual) return NO_ENCONTRADO;

  const set: Partial<typeof u.$inferInsert> = {};
  const antes: Record<string, unknown> = {};
  const despues: Record<string, unknown> = {};

  if (cambios.itemName !== undefined) {
    const limpio = cambios.itemName.trim();
    if (!limpio) return { ok: false, status: 400, code: "objeto_requerido", message: "El nombre del objeto es obligatorio." };
    if (limpio.length > 300) return { ok: false, status: 400, code: "objeto_largo", message: "El nombre del objeto puede tener hasta 300 letras." };
    if (limpio !== actual.itemName) {
      antes.itemName = actual.itemName;
      despues.itemName = limpio;
      set.itemName = limpio;
    }
  }
  if (cambios.quantity !== undefined) {
    if (cambios.quantity !== null && (!Number.isInteger(cambios.quantity) || cambios.quantity <= 0 || cambios.quantity > 100_000)) {
      return { ok: false, status: 400, code: "cantidad_invalida", message: "La cantidad debe ser un entero mayor que cero." };
    }
    if (cambios.quantity !== actual.quantity) {
      antes.quantity = actual.quantity;
      despues.quantity = cambios.quantity;
      set.quantity = cambios.quantity;
    }
  }
  if (cambios.folio !== undefined) {
    const folio = cambios.folio?.trim().slice(0, 60) || null;
    if (folio !== actual.folio) {
      antes.folio = actual.folio;
      despues.folio = folio;
      set.folio = folio;
    }
  }
  if (cambios.requestedAt !== undefined) {
    const f = fechaOpcional(cambios.requestedAt);
    if (f === "invalida") return { ok: false, status: 400, code: "fecha_invalida", message: "La fecha del pedido no es válida." };
    set.requestedAt = f;
  }
  if (cambios.totalCost !== undefined) {
    if (cambios.totalCost !== null && (!Number.isFinite(cambios.totalCost) || cambios.totalCost < 0)) {
      return { ok: false, status: 400, code: "costo_invalido", message: "El costo no puede ser negativo." };
    }
    if (cambios.totalCost !== actual.totalCost) {
      antes.totalCost = actual.totalCost;
      despues.totalCost = cambios.totalCost;
      set.totalCost = cambios.totalCost;
    }
  }
  if (cambios.advanceAmount !== undefined) {
    if (cambios.advanceAmount !== null && (!Number.isFinite(cambios.advanceAmount) || cambios.advanceAmount < 0)) {
      return { ok: false, status: 400, code: "anticipo_invalido", message: "El anticipo no puede ser negativo." };
    }
    if (cambios.advanceAmount !== actual.advanceAmount) {
      antes.advanceAmount = actual.advanceAmount;
      despues.advanceAmount = cambios.advanceAmount;
      set.advanceAmount = cambios.advanceAmount;
    }
  }
  if (cambios.deliveryStatus !== undefined) {
    if (!(ESTADOS_UTILIDAD as readonly string[]).includes(cambios.deliveryStatus)) {
      return { ok: false, status: 400, code: "estado_invalido", message: "Elige un estado de entrega válido." };
    }
    if (cambios.deliveryStatus !== actual.deliveryStatus) {
      antes.deliveryStatus = actual.deliveryStatus;
      despues.deliveryStatus = cambios.deliveryStatus;
      set.deliveryStatus = cambios.deliveryStatus;
    }
  }
  if (cambios.notes !== undefined) {
    const notes = cambios.notes?.trim().slice(0, 1000) || null;
    if (notes !== actual.notes) {
      antes.notes = actual.notes ? "(cifrado)" : null;
      despues.notes = notes ? "(cifrado)" : null;
      set.notes = notes;
    }
  }

  const actualizada = await db.transaction(async (tx) => {
    const [fila] = await tx
      .update(u)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(u.id, utilityId), eq(u.contactId, contactId)))
      .returning();

    if (Object.keys(despues).length > 0) {
      await tx.insert(schema.auditLogs).values({
        actorUserId: actor.actorId,
        action: "contacts.utility_update",
        entityType: "contact_utility",
        entityId: utilityId,
        correlationId: actor.correlationId,
        beforeData: antes,
        afterData: despues
      });
    }

    const [autor] = await tx
      .select({ displayName: schema.userProfiles.displayName })
      .from(schema.userProfiles)
      .where(eq(schema.userProfiles.id, fila!.createdByUserId))
      .limit(1);

    return { ...fila!, createdByName: autor?.displayName ?? "Integrante" };
  });

  return { ok: true, datos: { utilidad: mapearFila(actualizada) } };
}

/**
 * Registra una utilidad proveniente de la importación de Excel. Usa `clientRequestId` para que
 * reenviar una tanda tras un corte de señal nunca duplique el apoyo en la ficha.
 */
export async function registrarUtilidadDesdeImportacion(
  actor: ActorContext,
  contactId: string,
  utilidad: UtilidadPreparada,
  clientRequestId: string
): Promise<void> {
  const db = getDatabaseClient();
  const u = schema.contactUtilities;
  const ahora = new Date();

  const [insertada] = await db
    .insert(u)
    .values({
      contactId,
      itemName: utilidad.itemName,
      quantity: utilidad.quantity,
      folio: utilidad.folio,
      requestedAt: utilidad.requestedAt,
      totalCost: utilidad.totalCost,
      advanceAmount: utilidad.advanceAmount,
      deliveryStatus: utilidad.deliveryStatus,
      notes: utilidad.notes,
      source: "importacion",
      sourceSheet: utilidad.sourceSheet,
      createdByUserId: actor.actorId,
      clientRequestId,
      createdAt: ahora,
      updatedAt: ahora
    })
    .onConflictDoNothing({ target: u.clientRequestId, where: sql`${u.clientRequestId} IS NOT NULL` })
    .returning({ id: u.id });

  if (insertada) {
    await db.insert(schema.auditLogs).values({
      actorUserId: actor.actorId,
      action: "contacts.utility_create",
      entityType: "contact_utility",
      entityId: insertada.id,
      correlationId: actor.correlationId,
      beforeData: null,
      afterData: {
        contactId,
        itemName: utilidad.itemName,
        quantity: utilidad.quantity,
        deliveryStatus: utilidad.deliveryStatus,
        source: "importacion"
      }
    });
  }
}
