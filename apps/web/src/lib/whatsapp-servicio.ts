import crypto from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";

import type { ActorContext } from "@tonala/shared/auth";
import { decryptData, esValorCifrado, huellaDeTelefono, schema } from "@tonala/shared/database";

import { hashPassword } from "@/lib/auth";
import { contactIdRestriction, contactosVisibles, veCiudadano } from "@/lib/contact-visibility";
import { getDatabaseClient } from "@/lib/db-client";
import { crearUnaSolaVez } from "@/lib/idempotencia";
import { esUuid } from "@/lib/ids";
import { buscarMunicipio } from "@/lib/municipios-jalisco";
import { resolveUserNetworkScope, type UserNetworkScope } from "@/lib/network-hierarchy";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordatoriosDe } from "@/lib/recordatorios";
import {
  esCumpleanosHoy,
  estaEnHorarioPermitido,
  fechaEnJalisco,
  normalizarPreferenciasAlerta,
  REGLAS_POR_OMISION,
  renderizarPlantilla,
  siguienteMomentoPermitido,
  telefonoNacional10,
  type PreferenciasAlertas,
  type ProveedorWhatsapp
} from "@/lib/whatsapp-dominio";

const wa = schema.whatsappAccounts;
const convs = schema.inboxConversations;
const msgs = schema.inboxMessages;
const queue = schema.whatsappOutboundQueue;
const campaigns = schema.whatsappCampaigns;
const rules = schema.whatsappAutomationRules;
const dispatchLog = schema.whatsappDispatchLog;

export type FalloWhatsapp = { ok: false; status: number; code: string; message: string };
const fallo = (status: number, code: string, message: string): FalloWhatsapp => ({ ok: false, status, code, message });

function hashSecreto(valor: string): string {
  const llave = process.env.DATABASE_ENCRYPTION_KEY || "jalisco-os-whatsapp-key";
  return crypto.createHmac("sha256", llave).update(valor).digest("hex");
}

function hashTokenAleatorio(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function urlBaseDeLaApp(): string {
  const dominio = process.env.DOMAIN?.trim();
  if (dominio && dominio !== "localhost") {
    return dominio.startsWith("http") ? dominio.replace(/\/$/, "") : `https://${dominio}`;
  }
  return "http://localhost:3000";
}

async function auditar(
  actor: ActorContext,
  action: string,
  entityType: string,
  entityId: string,
  afterData: Record<string, unknown>,
  beforeData: Record<string, unknown> | null = null
) {
  await getDatabaseClient().insert(schema.auditLogs).values({
    actorUserId: actor.actorId,
    action,
    entityType,
    entityId,
    beforeData,
    afterData,
    correlationId: actor.correlationId
  });
}

// -----------------------------------------------------------------------------
// 1. Cuentas de conexión WhatsApp (Baileys QR / Meta / Mock)
// -----------------------------------------------------------------------------

export async function asegurarCuentaPrincipalWhatsapp() {
  const db = getDatabaseClient();
  const proveedorEnv = process.env.WHATSAPP_PROVIDER?.trim();
  const proveedorEsperado: ProveedorWhatsapp | null =
    proveedorEnv === "baileys" || proveedorEnv === "meta" || proveedorEnv === "mock" ? proveedorEnv : null;
  const provider: ProveedorWhatsapp = proveedorEsperado ?? "baileys";
  const dailyLimit = Math.max(10, Math.min(50_000, Number(process.env.WHATSAPP_DAILY_LIMIT || "150") || 150));

  const [existente] = await db.select().from(wa).orderBy(wa.createdAt).limit(1);
  if (existente) {
    // Si cambió WHATSAPP_PROVIDER en .env (p. ej. al migrar del modo temporal Baileys QR a Meta Cloud API),
    // sincroniza el registro automáticamente sin intervención manual en base de datos.
    if (proveedorEsperado && existente.provider !== proveedorEsperado) {
      const metaLista =
        proveedorEsperado === "meta" &&
        Boolean(process.env.WHATSAPP_META_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_META_PHONE_NUMBER_ID?.trim());
      const nuevoEstado =
        proveedorEsperado === "mock" || metaLista ? "connected" : "disconnected";
      const [actualizada] = await db
        .update(wa)
        .set({
          provider: proveedorEsperado,
          status: nuevoEstado,
          qrText: null,
          command: null,
          lastError:
            proveedorEsperado === "meta" && !metaLista
              ? "Faltan WHATSAPP_META_ACCESS_TOKEN o WHATSAPP_META_PHONE_NUMBER_ID en .env."
              : null,
          updatedAt: new Date()
        })
        .where(eq(wa.id, existente.id))
        .returning();
      return actualizada ?? existente;
    }
    return existente;
  }

  const [creada] = await db
    .insert(wa)
    .values({
      label: "WhatsApp Principal · Jalisco OS",
      provider,
      status: "disconnected",
      dailyLimit
    })
    .returning();
  return creada!;
}

export type ResumenCuentaWhatsapp = {
  id: string;
  label: string;
  provider: string;
  status: string;
  qrText: string | null;
  qrUpdatedAt: string | null;
  connectedPhoneMask: string | null;
  dailyLimit: number;
  enviadosHoy: number;
  enCola: number;
  fallidos: number;
  command: string | null;
  lastError: string | null;
  lastHeartbeatAt: string | null;
  workerActivo: boolean;
  geminiActivo: boolean;
  /** Cuentas activas del sistema y cuántas ya ligaron su WhatsApp (solo lo ve el maestro: es de todo el estado). */
  equipoTotal: number;
  equipoVinculado: number;
};

function enmascararTelefono(tel: string | null | undefined): string | null {
  if (!tel || esValorCifrado(tel)) return null;
  const d = tel.replace(/\D/g, "");
  if (d.length < 4) return null;
  return `•••• ${d.slice(-4)}`;
}

export async function obtenerResumenCuentaWhatsapp(alcance: UserNetworkScope): Promise<ResumenCuentaWhatsapp | null> {
  if (!alcance.isMaster) return null;
  const cuenta = await asegurarCuentaPrincipalWhatsapp();
  const db = getDatabaseClient();
  const inicioDia = new Date();
  inicioDia.setHours(0, 0, 0, 0);

  const { rows } = await db.execute<{ enviados: number; en_cola: number; fallidos: number }>(sql`
    SELECT
      -- Lo mismo que cuenta el tope del worker: solo lo automático (prioridad 3 a 5), no las respuestas.
      count(*) FILTER (WHERE status = 'sent' AND priority >= 3 AND sent_at >= now() - interval '24 hours')::int AS enviados,
      count(*) FILTER (WHERE status IN ('pending', 'processing'))::int AS en_cola,
      count(*) FILTER (WHERE status IN ('failed', 'dead_letter') AND created_at >= now() - interval '24 hours')::int AS fallidos
    FROM whatsapp_outbound_queue
  `);

  const { rows: equipo } = await db.execute<{ total: number; vinculados: number }>(sql`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE whatsapp_verified_phone_hash IS NOT NULL)::int AS vinculados
    FROM user_profiles
    WHERE status = 'active'
  `);

  const haceDosMin = Date.now() - 2 * 60 * 1000;
  const workerActivo = Boolean(cuenta.lastHeartbeatAt && cuenta.lastHeartbeatAt.getTime() >= haceDosMin);

  return {
    id: cuenta.id,
    label: cuenta.label,
    provider: cuenta.provider,
    status: cuenta.status,
    qrText: cuenta.status === "qr" ? cuenta.qrText : null,
    qrUpdatedAt: cuenta.qrUpdatedAt ? cuenta.qrUpdatedAt.toISOString() : null,
    connectedPhoneMask: enmascararTelefono(cuenta.connectedPhoneEncrypted),
    dailyLimit: cuenta.dailyLimit,
    enviadosHoy: rows[0]?.enviados ?? 0,
    enCola: rows[0]?.en_cola ?? 0,
    fallidos: rows[0]?.fallidos ?? 0,
    command: cuenta.command,
    lastError: cuenta.lastError,
    lastHeartbeatAt: cuenta.lastHeartbeatAt ? cuenta.lastHeartbeatAt.toISOString() : null,
    workerActivo,
    geminiActivo: Boolean(process.env.GEMINI_API_KEY?.trim()),
    equipoTotal: equipo[0]?.total ?? 0,
    equipoVinculado: equipo[0]?.vinculados ?? 0
  };
}

export async function ordenarComandoCuentaWhatsapp(
  actor: ActorContext,
  alcance: UserNetworkScope,
  datos: { command?: "connect" | "disconnect" | "reset_auth" | undefined; dailyLimit?: number | undefined }
): Promise<{ ok: true } | FalloWhatsapp> {
  if (!alcance.isMaster) {
    return fallo(403, "forbidden", "Solo el administrador maestro gestiona la conexión de WhatsApp: la línea es una sola para todo el estado.");
  }
  const cuenta = await asegurarCuentaPrincipalWhatsapp();
  const db = getDatabaseClient();

  const cambios: Partial<typeof wa.$inferInsert> = { updatedAt: new Date() };
  if (datos.command) {
    cambios.command = datos.command;
    cambios.commandRequestedAt = new Date();
    cambios.lastError = null;
    if (datos.command === "connect") cambios.status = "connecting";
  }
  if (datos.dailyLimit !== undefined) {
    if (!Number.isInteger(datos.dailyLimit) || datos.dailyLimit < 10 || datos.dailyLimit > 50_000) {
      return fallo(400, "limite_invalido", "El límite diario debe estar entre 10 y 50,000 mensajes.");
    }
    cambios.dailyLimit = datos.dailyLimit;
  }

  await db.update(wa).set(cambios).where(eq(wa.id, cuenta.id));
  await auditar(actor, "whatsapp.account_command", "whatsapp_account", cuenta.id, {
    command: datos.command ?? null,
    dailyLimit: datos.dailyLimit ?? cuenta.dailyLimit
  });
  return { ok: true };
}

// -----------------------------------------------------------------------------
// 2. Cola saliente confiable (idempotente, cifrada y con respeto a bajas)
// -----------------------------------------------------------------------------

export async function encolarMensajeWhatsapp(entrada: {
  telefono: string;
  mensaje: string;
  idempotencyKey: string;
  priority?: 1 | 2 | 3 | 4 | 5 | undefined;
  accountId?: string | null | undefined;
  conversationId?: string | null | undefined;
  campaignId?: string | null | undefined;
  ruleId?: string | null | undefined;
  contactId?: string | null | undefined;
  userProfileId?: string | null | undefined;
  mediaFileName?: string | null | undefined;
  scheduledFor?: Date | undefined;
  ignorarOptOut?: boolean | undefined;
}): Promise<{ encolado: boolean; queueId: string | null }> {
  const telLimpio = telefonoNacional10(entrada.telefono);
  const huella = telLimpio ? huellaDeTelefono(telLimpio) : null;
  if (!telLimpio || !huella) return { encolado: false, queueId: null };

  const db = getDatabaseClient();
  // Regla inviolable: si el ciudadano pidió baja, nunca se le vuelven a enviar avisos ni campañas.
  if (entrada.contactId && !entrada.ignorarOptOut) {
    const [contacto] = await db
      .select({ baja: schema.contacts.whatsappOptOutAt, status: schema.contacts.status })
      .from(schema.contacts)
      .where(eq(schema.contacts.id, entrada.contactId))
      .limit(1);
    if (!contacto || contacto.status !== "active" || contacto.baja) {
      return { encolado: false, queueId: null };
    }
  }

  const accountId = entrada.accountId ?? (await asegurarCuentaPrincipalWhatsapp()).id;
  const insertados = await db
    .insert(queue)
    .values({
      accountId,
      conversationId: entrada.conversationId ?? null,
      priority: entrada.priority ?? 3,
      idempotencyKey: entrada.idempotencyKey,
      recipientPhoneEncrypted: telLimpio,
      recipientPhoneHash: huella,
      messageTextEncrypted: entrada.mensaje,
      mediaFileName: entrada.mediaFileName ?? null,
      campaignId: entrada.campaignId ?? null,
      ruleId: entrada.ruleId ?? null,
      contactId: entrada.contactId ?? null,
      userProfileId: entrada.userProfileId ?? null,
      status: "pending",
      scheduledFor: entrada.scheduledFor ?? new Date()
    })
    .onConflictDoNothing({ target: queue.idempotencyKey })
    .returning({ id: queue.id });

  return { encolado: insertados.length > 0, queueId: insertados[0]?.id ?? null };
}

// -----------------------------------------------------------------------------
// 3. Vinculación de cuenta interna (/perfil <-> WhatsApp) y preferencias
// -----------------------------------------------------------------------------

export async function obtenerEstadoWhatsappDeUsuario(userId: string) {
  const db = getDatabaseClient();
  const [u] = await db
    .select({
      verifiedHash: schema.userProfiles.whatsappVerifiedPhoneHash,
      verifiedAt: schema.userProfiles.whatsappVerifiedAt,
      prefs: schema.userProfiles.whatsappAlertPrefs
    })
    .from(schema.userProfiles)
    .where(eq(schema.userProfiles.id, userId))
    .limit(1);

  const [cuenta] = await db
    .select({
      status: wa.status,
      connectedPhoneEncrypted: wa.connectedPhoneEncrypted
    })
    .from(wa)
    .orderBy(wa.createdAt)
    .limit(1);

  const numeroBot = cuenta?.connectedPhoneEncrypted && !esValorCifrado(cuenta.connectedPhoneEncrypted)
    ? telefonoNacional10(cuenta.connectedPhoneEncrypted)
    : null;

  return {
    vinculado: Boolean(u?.verifiedHash),
    verificadoEn: u?.verifiedAt ? u.verifiedAt.toISOString() : null,
    preferencias: normalizarPreferenciasAlerta(u?.prefs),
    botConectado: cuenta?.status === "connected",
    numeroBot
  };
}

/** Intentos de `VINCULAR` por número de WhatsApp y por hora. */
export const INTENTOS_DE_VINCULAR_POR_HORA = 5;

export async function generarCodigoVinculacion(actor: ActorContext): Promise<{
  codigo: string;
  expiraEn: string;
  enlaceWhatsapp: string | null;
}> {
  const db = getDatabaseClient();
  const codigo = String(crypto.randomInt(100_000, 999_999));
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  // Un solo código vivo por persona: los anteriores se anulan, para no dejar varios por adivinar.
  await db
    .update(schema.whatsappLinkCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(schema.whatsappLinkCodes.userId, actor.actorId), isNull(schema.whatsappLinkCodes.usedAt)));

  await db.insert(schema.whatsappLinkCodes).values({
    userId: actor.actorId,
    codeHash: hashSecreto(`vincular:${codigo}`),
    expiresAt
  });

  const estado = await obtenerEstadoWhatsappDeUsuario(actor.actorId);
  const enlaceWhatsapp = estado.numeroBot
    ? `https://wa.me/52${estado.numeroBot}?text=${encodeURIComponent(`VINCULAR ${codigo}`)}`
    : null;

  return { codigo, expiraEn: expiresAt.toISOString(), enlaceWhatsapp };
}

export async function consumirCodigoVinculacion(
  codigo: string,
  telefonoRemitente: string
): Promise<{ ok: true; userId: string; displayName: string; roleKey: string } | { ok: false; motivo: string }> {
  const tel = telefonoNacional10(telefonoRemitente);
  const huella = tel ? huellaDeTelefono(tel) : null;
  if (!tel || !huella) return { ok: false, motivo: "No pudimos leer tu número de teléfono." };

  const db = getDatabaseClient();
  // Un código de 6 dígitos se adivina probando: cada número tiene 5 intentos por hora. Quien vincula de
  // verdad lo logra al primero; quien prueba códigos se queda sin intentos y queda en la auditoría.
  if (!checkRateLimit(`wa-vincular:${huella}`, INTENTOS_DE_VINCULAR_POR_HORA, 60 * 60 * 1000).allowed) {
    if (checkRateLimit(`wa-vincular-aviso:${huella}`, 1, 60 * 60 * 1000).allowed) {
      await db.insert(schema.auditLogs).values({
        actorUserId: null,
        action: "whatsapp.link_attempt_blocked",
        entityType: "whatsapp_account",
        entityId: (await asegurarCuentaPrincipalWhatsapp()).id,
        afterData: { telefono: `•••• ${tel.slice(-4)}` },
        correlationId: crypto.randomUUID()
      });
    }
    return { ok: false, motivo: "Demasiados intentos. Espera una hora y genera un código nuevo en Mi perfil → WhatsApp." };
  }
  const codeHash = hashSecreto(`vincular:${codigo.trim()}`);

  const [fila] = await db
    .select({
      id: schema.whatsappLinkCodes.id,
      userId: schema.whatsappLinkCodes.userId,
      expiresAt: schema.whatsappLinkCodes.expiresAt,
      usedAt: schema.whatsappLinkCodes.usedAt
    })
    .from(schema.whatsappLinkCodes)
    .where(eq(schema.whatsappLinkCodes.codeHash, codeHash))
    .limit(1);

  if (!fila || fila.usedAt || fila.expiresAt.getTime() < Date.now()) {
    return { ok: false, motivo: "Ese código ya venció o no existe. Genera uno nuevo en Mi perfil → WhatsApp." };
  }

  const [usuario] = await db
    .select({
      id: schema.userProfiles.id,
      displayName: schema.userProfiles.displayName,
      status: schema.userProfiles.status,
      roleKey: schema.roles.key
    })
    .from(schema.userProfiles)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.userProfiles.roleId))
    .where(eq(schema.userProfiles.id, fila.userId))
    .limit(1);

  if (!usuario || usuario.status !== "active") {
    return { ok: false, motivo: "Tu cuenta no está activa." };
  }

  await db.transaction(async (tx) => {
    // Si otra cuenta tenía ese mismo WhatsApp verificado, se desvincula primero (índice único).
    await tx
      .update(schema.userProfiles)
      .set({ whatsappVerifiedPhoneHash: null, whatsappVerifiedAt: null, updatedAt: new Date() })
      .where(eq(schema.userProfiles.whatsappVerifiedPhoneHash, huella));

    await tx
      .update(schema.userProfiles)
      .set({
        whatsappVerifiedPhoneHash: huella,
        whatsappVerifiedAt: new Date(),
        phone: tel,
        phoneHash: huella,
        updatedAt: new Date()
      })
      .where(eq(schema.userProfiles.id, usuario.id));

    await tx
      .update(schema.whatsappLinkCodes)
      .set({ usedAt: new Date() })
      .where(eq(schema.whatsappLinkCodes.id, fila.id));

    await tx.insert(schema.auditLogs).values({
      actorUserId: usuario.id,
      action: "whatsapp.account_link",
      entityType: "user_profile",
      entityId: usuario.id,
      afterData: { vinculado: true },
      correlationId: crypto.randomUUID()
    });
  });

  return { ok: true, userId: usuario.id, displayName: usuario.displayName, roleKey: usuario.roleKey };
}

export async function desvincularWhatsappDeUsuario(actor: ActorContext): Promise<void> {
  const db = getDatabaseClient();
  await db
    .update(schema.userProfiles)
    .set({ whatsappVerifiedPhoneHash: null, whatsappVerifiedAt: null, updatedAt: new Date() })
    .where(eq(schema.userProfiles.id, actor.actorId));
  await auditar(actor, "whatsapp.account_unlink", "user_profile", actor.actorId, { vinculado: false });
}

export async function actualizarPreferenciasWhatsapp(
  userId: string,
  entrada: { [K in keyof PreferenciasAlertas]?: PreferenciasAlertas[K] | undefined }
): Promise<PreferenciasAlertas> {
  const db = getDatabaseClient();
  const [actual] = await db
    .select({ prefs: schema.userProfiles.whatsappAlertPrefs })
    .from(schema.userProfiles)
    .where(eq(schema.userProfiles.id, userId))
    .limit(1);
  const combinadas = normalizarPreferenciasAlerta({ ...normalizarPreferenciasAlerta(actual?.prefs), ...entrada });
  await db
    .update(schema.userProfiles)
    .set({ whatsappAlertPrefs: combinadas, updatedAt: new Date() })
    .where(eq(schema.userProfiles.id, userId));
  return combinadas;
}

// -----------------------------------------------------------------------------
// 4. Activación de cuentas por enlace seguro (sin contraseñas en WhatsApp)
// -----------------------------------------------------------------------------

export async function crearEnlaceActivacionCuenta(userId: string, createdByUserId?: string): Promise<string> {
  const db = getDatabaseClient();
  const rawToken = crypto.randomBytes(24).toString("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.insert(schema.accountActivationTokens).values({
    userId,
    tokenHash: hashTokenAleatorio(rawToken),
    expiresAt,
    createdByUserId: createdByUserId ?? null
  });
  return `${urlBaseDeLaApp()}/activar-cuenta?token=${rawToken}`;
}

export async function activarCuentaConToken(
  rawToken: string,
  nuevaContrasena: string
): Promise<{ ok: true; email: string; displayName: string } | FalloWhatsapp> {
  const token = rawToken.trim();
  if (token.length < 16) return fallo(400, "token_invalido", "El enlace de activación no es válido.");
  if (nuevaContrasena.length < 6 || nuevaContrasena.length > 200) {
    return fallo(400, "contrasena_corta", "La contraseña debe tener al menos 6 caracteres.");
  }

  const db = getDatabaseClient();
  const tokenHash = hashTokenAleatorio(token);
  const [fila] = await db
    .select({
      id: schema.accountActivationTokens.id,
      userId: schema.accountActivationTokens.userId,
      expiresAt: schema.accountActivationTokens.expiresAt,
      usedAt: schema.accountActivationTokens.usedAt
    })
    .from(schema.accountActivationTokens)
    .where(eq(schema.accountActivationTokens.tokenHash, tokenHash))
    .limit(1);

  if (!fila || fila.usedAt || fila.expiresAt.getTime() < Date.now()) {
    return fallo(410, "token_expirado", "Este enlace ya venció o ya se usó. Pide uno nuevo a tu coordinador o administración.");
  }

  const [u] = await db
    .select({ id: schema.userProfiles.id, email: schema.userProfiles.email, displayName: schema.userProfiles.displayName, status: schema.userProfiles.status })
    .from(schema.userProfiles)
    .where(eq(schema.userProfiles.id, fila.userId))
    .limit(1);

  if (!u || u.status !== "active") {
    return fallo(403, "cuenta_inactiva", "Tu cuenta todavía no está autorizada o fue dada de baja.");
  }

  const passwordHash = await hashPassword(nuevaContrasena);
  await db.transaction(async (tx) => {
    await tx
      .update(schema.userProfiles)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(schema.userProfiles.id, u.id));
    await tx
      .update(schema.accountActivationTokens)
      .set({ usedAt: new Date() })
      .where(eq(schema.accountActivationTokens.id, fila.id));
    await tx.insert(schema.auditLogs).values({
      actorUserId: u.id,
      action: "whatsapp.account_activate",
      entityType: "user_profile",
      entityId: u.id,
      afterData: { activada: true },
      correlationId: crypto.randomUUID()
    });
  });

  return { ok: true, email: u.email, displayName: u.displayName };
}

// -----------------------------------------------------------------------------
// 5. Bandeja de conversaciones y mensajes con estricto control de alcance
// -----------------------------------------------------------------------------

async function condicionConversacionesVisibles(alcance: UserNetworkScope): Promise<SQL | undefined> {
  if (alcance.isMaster) return undefined;
  const visibles = await contactosVisibles(alcance);
  const condContacto = contactIdRestriction(visibles, convs.contactId);
  const partes: SQL[] = [];

  if (condContacto) {
    partes.push(and(isNotNull(convs.contactId), condContacto)!);
  } else if ("todos" in visibles) {
    return undefined;
  }

  if (alcance.allowedUserIds && alcance.allowedUserIds.length > 0) {
    partes.push(and(isNotNull(convs.userProfileId), inArray(convs.userProfileId, alcance.allowedUserIds))!);
  }

  if (alcance.isAdmin && alcance.adminMunicipalityId) {
    partes.push(eq(convs.municipalityId, alcance.adminMunicipalityId));
  }

  if (partes.length === 0) return sql`false`;
  return partes.length === 1 ? partes[0] : or(...partes);
}

export type ConversacionListaItem = {
  id: string;
  nombre: string;
  tipo: "ciudadano" | "equipo" | "desconocido";
  colonia: string | null;
  contactId: string | null;
  userProfileId: string | null;
  status: string;
  aiPaused: boolean;
  unreadCount: number;
  lastMessageAt: string;
  ultimoMensaje: string | null;
  ultimaIntencion: string | null;
};

export async function consultarConversacionesWhatsapp(
  alcance: UserNetworkScope,
  filtros: { q?: string | undefined; soloNoLeidas?: boolean | undefined; tipo?: "todos" | "ciudadano" | "equipo" | undefined } = {}
): Promise<ConversacionListaItem[]> {
  if (!alcance.isAdmin && !alcance.isLeader && alcance.roleKey !== "direction" && alcance.roleKey !== "territorial_coordinator") {
    return [];
  }
  const db = getDatabaseClient();
  const condAlcance = await condicionConversacionesVisibles(alcance);
  const condiciones: SQL[] = [eq(convs.channel, "whatsapp")];
  if (condAlcance) condiciones.push(condAlcance);
  if (filtros.soloNoLeidas) condiciones.push(sql`${convs.unreadCount} > 0`);
  if (filtros.tipo === "equipo") condiciones.push(isNotNull(convs.userProfileId));
  if (filtros.tipo === "ciudadano") condiciones.push(isNull(convs.userProfileId));

  const filas = await db
    .select({
      id: convs.id,
      contactId: convs.contactId,
      userProfileId: convs.userProfileId,
      status: convs.status,
      aiPaused: convs.aiPaused,
      unreadCount: convs.unreadCount,
      lastMessageAt: convs.lastMessageAt,
      contactName: schema.contacts.displayName,
      contactColony: schema.contacts.colony,
      userName: schema.userProfiles.displayName
    })
    .from(convs)
    .leftJoin(schema.contacts, eq(convs.contactId, schema.contacts.id))
    .leftJoin(schema.userProfiles, eq(convs.userProfileId, schema.userProfiles.id))
    .where(and(...condiciones))
    .orderBy(desc(convs.lastMessageAt))
    .limit(60);

  if (filas.length === 0) return [];

  const convIds = filas.map((f) => f.id);
  const ultimos = await db
    .select({
      conversationId: msgs.conversationId,
      content: msgs.content,
      contentEncrypted: msgs.contentEncrypted,
      aiIntent: msgs.aiIntent,
      createdAt: msgs.createdAt
    })
    .from(msgs)
    .where(inArray(msgs.conversationId, convIds))
    .orderBy(desc(msgs.createdAt));

  const ultimoPorConv = new Map<string, { texto: string; intencion: string | null }>();
  for (const m of ultimos) {
    if (ultimoPorConv.has(m.conversationId)) continue;
    const textoPlano = m.contentEncrypted && !esValorCifrado(m.contentEncrypted)
      ? m.contentEncrypted
      : m.content === "[cifrado]"
        ? ""
        : m.content;
    ultimoPorConv.set(m.conversationId, { texto: textoPlano.slice(0, 120), intencion: m.aiIntent });
  }

  const termino = filtros.q?.trim().toLowerCase() ?? "";
  return filas
    .map((f): ConversacionListaItem => {
      const tipo: ConversacionListaItem["tipo"] = f.userProfileId ? "equipo" : f.contactId ? "ciudadano" : "desconocido";
      const nombre = f.userName || f.contactName || "Vecino por identificar";
      const colonia = f.contactColony && !esValorCifrado(f.contactColony) ? f.contactColony : null;
      const ult = ultimoPorConv.get(f.id);
      return {
        id: f.id,
        nombre,
        tipo,
        colonia,
        contactId: f.contactId,
        userProfileId: f.userProfileId,
        status: f.status,
        aiPaused: f.aiPaused,
        unreadCount: f.unreadCount,
        lastMessageAt: f.lastMessageAt.toISOString(),
        ultimoMensaje: ult?.texto ?? null,
        ultimaIntencion: ult?.intencion ?? null
      };
    })
    .filter((item) => {
      if (!termino) return true;
      return (
        item.nombre.toLowerCase().includes(termino) ||
        (item.colonia?.toLowerCase().includes(termino) ?? false) ||
        (item.ultimoMensaje?.toLowerCase().includes(termino) ?? false)
      );
    });
}

export async function obtenerHiloWhatsapp(actor: ActorContext, alcance: UserNetworkScope, conversationId: string) {
  if (!esUuid(conversationId)) return fallo(404, "not_found", "Conversación no encontrada.");
  const db = getDatabaseClient();
  const condAlcance = await condicionConversacionesVisibles(alcance);

  const [conv] = await db
    .select({
      id: convs.id,
      contactId: convs.contactId,
      userProfileId: convs.userProfileId,
      status: convs.status,
      aiPaused: convs.aiPaused,
      lastMessageAt: convs.lastMessageAt,
      contactName: schema.contacts.displayName,
      contactOptOut: schema.contacts.whatsappOptOutAt,
      userName: schema.userProfiles.displayName
    })
    .from(convs)
    .leftJoin(schema.contacts, eq(convs.contactId, schema.contacts.id))
    .leftJoin(schema.userProfiles, eq(convs.userProfileId, schema.userProfiles.id))
    .where(and(eq(convs.id, conversationId), eq(convs.channel, "whatsapp"), condAlcance))
    .limit(1);

  if (!conv) return fallo(404, "not_found", "Conversación no encontrada.");

  // Si el administrador maestro consulta una conversación de ciudadano, queda en auditoría.
  if (alcance.isMaster && conv.contactId) {
    await auditar(actor, "master.view", "contact", conv.contactId, { pantalla: "/whatsapp" });
  }

  await db.update(convs).set({ unreadCount: 0 }).where(eq(convs.id, conv.id));

  const mensajes = await db
    .select({
      id: msgs.id,
      direction: msgs.direction,
      content: msgs.content,
      contentEncrypted: msgs.contentEncrypted,
      messageType: msgs.messageType,
      mediaFileName: msgs.mediaFileName,
      aiIntent: msgs.aiIntent,
      aiConfidence: msgs.aiConfidence,
      deliveryStatus: msgs.deliveryStatus,
      sentByUserId: msgs.sentByUserId,
      sentByName: schema.userProfiles.displayName,
      createdAt: msgs.createdAt
    })
    .from(msgs)
    .leftJoin(schema.userProfiles, eq(msgs.sentByUserId, schema.userProfiles.id))
    .where(eq(msgs.conversationId, conv.id))
    .orderBy(msgs.createdAt)
    .limit(120);

  return {
    ok: true as const,
    conversacion: {
      id: conv.id,
      nombre: conv.userName || conv.contactName || "Vecino por identificar",
      tipo: conv.userProfileId ? "equipo" : conv.contactId ? "ciudadano" : "desconocido",
      contactId: conv.contactId,
      userProfileId: conv.userProfileId,
      dioBaja: Boolean(conv.contactOptOut),
      aiPaused: conv.aiPaused,
      lastMessageAt: conv.lastMessageAt.toISOString()
    },
    mensajes: mensajes.map((m) => ({
      id: m.id,
      direction: m.direction,
      texto: m.contentEncrypted && !esValorCifrado(m.contentEncrypted)
        ? m.contentEncrypted
        : m.content === "[cifrado]"
          ? ""
          : m.content,
      messageType: m.messageType,
      mediaUrl: m.mediaFileName ? `/api/uploads/${m.mediaFileName}` : null,
      aiIntent: m.aiIntent,
      aiConfidence: m.aiConfidence,
      deliveryStatus: m.deliveryStatus,
      sentByName: m.sentByName,
      createdAt: m.createdAt.toISOString()
    }))
  };
}

export async function enviarMensajeManualWhatsapp(
  actor: ActorContext,
  alcance: UserNetworkScope,
  entrada: { conversationId?: string | undefined; contactId?: string | undefined; texto: string; clientRequestId?: string | undefined }
): Promise<{ ok: true; messageId: string; conversationId: string } | FalloWhatsapp> {
  const texto = entrada.texto.trim();
  if (!texto || texto.length > 2000) return fallo(400, "mensaje_invalido", "Escribe un mensaje de 1 a 2,000 caracteres.");

  const db = getDatabaseClient();
  let convId = entrada.conversationId;
  let telefonoDestino: string | null = null;
  let contactId: string | null = null;

  if (convId) {
    if (!esUuid(convId)) return fallo(404, "not_found", "Conversación no encontrada.");
    const condAlcance = await condicionConversacionesVisibles(alcance);
    const [conv] = await db
      .select({
        id: convs.id,
        contactId: convs.contactId,
        phoneEncrypted: convs.phoneEncrypted,
        contactPhone: schema.contacts.phone,
        contactOptOut: schema.contacts.whatsappOptOutAt,
        userPhone: schema.userProfiles.phone
      })
      .from(convs)
      .leftJoin(schema.contacts, eq(convs.contactId, schema.contacts.id))
      .leftJoin(schema.userProfiles, eq(convs.userProfileId, schema.userProfiles.id))
      .where(and(eq(convs.id, convId), eq(convs.channel, "whatsapp"), condAlcance))
      .limit(1);
    if (!conv) return fallo(404, "not_found", "Conversación no encontrada.");
    if (conv.contactOptOut) return fallo(409, "contacto_dio_baja", "Este ciudadano pidió no recibir mensajes por WhatsApp.");
    contactId = conv.contactId;
    telefonoDestino = conv.phoneEncrypted || conv.contactPhone || conv.userPhone || null;
  } else if (entrada.contactId) {
    if (!esUuid(entrada.contactId)) return fallo(404, "not_found", "Ciudadano no encontrado.");
    if (!(await veCiudadano(alcance, entrada.contactId))) {
      return fallo(404, "not_found", "Ciudadano no encontrado.");
    }
    const [c] = await db
      .select({
        id: schema.contacts.id,
        phone: schema.contacts.phone,
        phoneHash: schema.contacts.phoneHash,
        municipalityId: schema.contacts.municipalityId,
        optOut: schema.contacts.whatsappOptOutAt
      })
      .from(schema.contacts)
      .where(eq(schema.contacts.id, entrada.contactId))
      .limit(1);
    if (!c || !c.phone || esValorCifrado(c.phone)) {
      return fallo(400, "sin_telefono", "Este ciudadano no tiene un teléfono válido registrado.");
    }
    if (c.optOut) return fallo(409, "contacto_dio_baja", "Este ciudadano pidió no recibir mensajes por WhatsApp.");
    contactId = c.id;
    telefonoDestino = c.phone;
    const tel10 = telefonoNacional10(c.phone);
    const huella = tel10 ? huellaDeTelefono(tel10) : c.phoneHash;
    if (!tel10 || !huella) return fallo(400, "sin_telefono", "El teléfono del ciudadano no es válido para WhatsApp.");

    const [existente] = await db
      .select({ id: convs.id })
      .from(convs)
      .where(and(eq(convs.channel, "whatsapp"), or(eq(convs.contactId, c.id), eq(convs.phoneHash, huella))))
      .limit(1);
    if (existente) {
      convId = existente.id;
    } else {
      const cuenta = await asegurarCuentaPrincipalWhatsapp();
      const [creada] = await db
        .insert(convs)
        .values({
          channel: "whatsapp",
          externalId: `wa:${huella}`,
          contactId: c.id,
          accountId: cuenta.id,
          municipalityId: c.municipalityId,
          phoneEncrypted: tel10,
          phoneHash: huella,
          status: "open",
          lastMessageAt: new Date()
        })
        .returning({ id: convs.id });
      convId = creada!.id;
    }
  } else {
    return fallo(400, "destino_requerido", "Indica a qué conversación o ciudadano enviar el mensaje.");
  }

  if (!telefonoDestino) return fallo(400, "sin_telefono", "No hay un teléfono válido en esta conversación.");

  const pausaHasta = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const [msg] = await db
    .insert(msgs)
    .values({
      conversationId: convId,
      direction: "outbound",
      content: "[cifrado]",
      contentEncrypted: texto,
      messageType: "text",
      deliveryStatus: "queued",
      sentByUserId: actor.actorId
    })
    .returning({ id: msgs.id });

  await db
    .update(convs)
    .set({ lastMessageAt: new Date(), aiPaused: true, aiPausedUntil: pausaHasta })
    .where(eq(convs.id, convId));

  const clave = entrada.clientRequestId ? `manual:${entrada.clientRequestId}` : `manual:${msg!.id}`;
  await encolarMensajeWhatsapp({
    telefono: telefonoDestino,
    mensaje: texto,
    idempotencyKey: clave,
    priority: 2,
    conversationId: convId,
    contactId
  });

  await auditar(actor, "whatsapp.message_send", "inbox_conversation", convId, {
    messageId: msg!.id,
    contactId
  });

  return { ok: true, messageId: msg!.id, conversationId: convId };
}

export async function alternarPausaIA(
  alcance: UserNetworkScope,
  conversationId: string,
  pausar: boolean
): Promise<{ ok: true; aiPaused: boolean } | FalloWhatsapp> {
  if (!esUuid(conversationId)) return fallo(404, "not_found", "Conversación no encontrada.");
  const condAlcance = await condicionConversacionesVisibles(alcance);
  const db = getDatabaseClient();
  const [conv] = await db
    .select({ id: convs.id })
    .from(convs)
    .where(and(eq(convs.id, conversationId), eq(convs.channel, "whatsapp"), condAlcance))
    .limit(1);
  if (!conv) return fallo(404, "not_found", "Conversación no encontrada.");

  await db
    .update(convs)
    .set({
      aiPaused: pausar,
      aiPausedUntil: pausar ? new Date(Date.now() + 24 * 60 * 60 * 1000) : null
    })
    .where(eq(convs.id, conv.id));
  return { ok: true, aiPaused: pausar };
}

// -----------------------------------------------------------------------------
// 6. Campañas conmemorativas y difusiones segmentadas (solo administración)
// -----------------------------------------------------------------------------

export type FiltrosSegmentoCampana = {
  municipio?: string | undefined;
  militancia?: string | undefined;
  soloConOptIn?: boolean | undefined;
  seccion?: number | undefined;
};

async function contactosDeSegmento(
  alcance: UserNetworkScope,
  filtros: FiltrosSegmentoCampana,
  /** Municipio de la campaña: cuando lo tiene, nunca sale de él, aunque la apruebe el maestro. */
  municipioDeLaCampana?: string | null
) {
  if (!alcance.isAdmin) return [];
  const db = getDatabaseClient();
  const c = schema.contacts;
  const condiciones: SQL[] = [eq(c.status, "active"), isNotNull(c.phone), isNull(c.whatsappOptOutAt)];
  if (municipioDeLaCampana) condiciones.push(eq(c.municipalityId, municipioDeLaCampana));

  if (!alcance.isMaster) {
    if (!alcance.adminMunicipalityId) return [];
    condiciones.push(eq(c.municipalityId, alcance.adminMunicipalityId));
  } else if (filtros.municipio) {
    const muni = buscarMunicipio(filtros.municipio)?.name;
    if (muni) {
      condiciones.push(
        sql`${c.municipalityId} = (SELECT id FROM municipalities WHERE name = ${muni} AND kind = 'municipio' LIMIT 1)`
      );
    }
  }

  if (filtros.soloConOptIn) {
    condiciones.push(eq(c.whatsappOptIn, true));
  }
  if (filtros.militancia && filtros.militancia !== "todas") {
    condiciones.push(eq(c.panMilitancy, filtros.militancia));
  }
  if (filtros.seccion && Number.isInteger(filtros.seccion)) {
    // Todas las secciones con ese número (no «la primera que salga»): el municipio ya lo acota arriba.
    condiciones.push(sql`${c.sectionId} IN (SELECT id FROM electoral_sections WHERE section_num = ${filtros.seccion})`);
  }

  const filas = await db
    .select({
      id: c.id,
      displayName: c.displayName,
      firstName: c.firstName,
      phone: c.phone,
      colony: c.colony,
      municipalityName: schema.municipalities.name
    })
    .from(c)
    .leftJoin(schema.municipalities, eq(c.municipalityId, schema.municipalities.id))
    .where(and(...condiciones))
    .limit(5000);

  return filas.filter((f) => f.phone && !esValorCifrado(f.phone) && Boolean(telefonoNacional10(f.phone)));
}

export async function previsualizarSegmentoCampana(alcance: UserNetworkScope, filtros: FiltrosSegmentoCampana) {
  if (!alcance.isAdmin) return fallo(403, "forbidden", "Solo administración puede crear campañas de WhatsApp.");
  const destinatarios = await contactosDeSegmento(alcance, filtros);
  return { ok: true as const, totalElegibles: destinatarios.length };
}

export async function crearCampanaWhatsapp(
  actor: ActorContext,
  alcance: UserNetworkScope,
  datos: {
    name: string;
    kind: "difusion" | "conmemorativo" | "cumpleanos" | "alerta";
    messageTemplate: string;
    segmentFilters: FiltrosSegmentoCampana;
    clientRequestId?: string | undefined;
  }
) {
  if (!alcance.isAdmin) return fallo(403, "forbidden", "Solo administración puede crear campañas.");
  const name = datos.name.trim();
  const messageTemplate = datos.messageTemplate.trim();
  if (!name || name.length > 120) return fallo(400, "nombre_invalido", "Escribe un nombre para la campaña (hasta 120 caracteres).");
  if (!messageTemplate || messageTemplate.length > 1800) {
    return fallo(400, "mensaje_invalido", "Escribe el mensaje de la campaña (hasta 1,800 caracteres).");
  }

  const db = getDatabaseClient();
  const buscar = async (clave: string) =>
    (await db
      .select({ id: campaigns.id, createdByUserId: campaigns.createdByUserId })
      .from(campaigns)
      .where(eq(campaigns.clientRequestId, clave))
      .limit(1))[0];

  const destinatarios = await contactosDeSegmento(alcance, datos.segmentFilters);
  let municipalityId: string | null = alcance.isMaster ? null : alcance.adminMunicipalityId;
  if (alcance.isMaster && datos.segmentFilters.municipio) {
    const muni = buscarMunicipio(datos.segmentFilters.municipio)?.name;
    if (muni) {
      const [m] = await db
        .select({ id: schema.municipalities.id })
        .from(schema.municipalities)
        .where(eq(schema.municipalities.name, muni))
        .limit(1);
      municipalityId = m?.id ?? null;
    }
  }

  const r = await crearUnaSolaVez({
    clave: datos.clientRequestId,
    indice: "whatsapp_campaigns_client_request_unique",
    buscar,
    creadaPor: (f) => f.createdByUserId,
    quien: actor.actorId,
    crear: async () => {
      const [creada] = await db
        .insert(campaigns)
        .values({
          name,
          kind: datos.kind,
          municipalityId,
          messageTemplate,
          segmentFilters: datos.segmentFilters,
          status: "borrador",
          totalTargeted: destinatarios.length,
          createdByUserId: actor.actorId,
          clientRequestId: datos.clientRequestId ?? null
        })
        .returning({ id: campaigns.id, createdByUserId: campaigns.createdByUserId });
      await auditar(actor, "whatsapp.campaign_create", "whatsapp_campaign", creada!.id, {
        kind: datos.kind,
        totalTargeted: destinatarios.length
      });
      return creada!;
    }
  });

  if (!r.ok) return fallo(409, "solicitud_repetida", "Esa solicitud de campaña ya se usó.");
  return { ok: true as const, campaignId: r.fila.id, totalTargeted: destinatarios.length, repetida: r.repetida };
}

export async function aprobarYEncolarCampana(actor: ActorContext, alcance: UserNetworkScope, campaignId: string) {
  if (!alcance.isAdmin) return fallo(403, "forbidden", "Solo administración puede aprobar campañas.");
  if (!esUuid(campaignId)) return fallo(404, "not_found", "Campaña no encontrada.");

  const db = getDatabaseClient();
  const [camp] = await db
    .select()
    .from(campaigns)
    .where(
      and(
        eq(campaigns.id, campaignId),
        alcance.isMaster ? undefined : alcance.adminMunicipalityId ? eq(campaigns.municipalityId, alcance.adminMunicipalityId) : sql`false`
      )
    )
    .limit(1);
  if (!camp) return fallo(404, "not_found", "Campaña no encontrada.");
  if (camp.status !== "borrador" && camp.status !== "pausada") {
    return fallo(409, "estado_invalido", "Esta campaña ya está en envío o finalizada.");
  }

  const filtros = (camp.segmentFilters ?? {}) as FiltrosSegmentoCampana;
  const destinatarios = await contactosDeSegmento(alcance, filtros, camp.municipalityId);
  const cuenta = await asegurarCuentaPrincipalWhatsapp();
  // Un envío masivo nunca sale en horario de silencio: aprobada de noche, sale a las 8.
  const saleA = siguienteMomentoPermitido(new Date());

  let encolados = 0;
  // Reanudar una campaña pausada: lo que se canceló al pausar vuelve a la cola (la clave de cada
  // destinatario ya existe, así que encolar de nuevo no hacía nada y la daba por «completada»).
  if (camp.status === "pausada") {
    const reanudadas = await db
      .update(schema.whatsappOutboundQueue)
      .set({ status: "pending", scheduledFor: saleA, nextAttemptAt: null, lockedAt: null, lockedBy: null })
      .where(and(eq(schema.whatsappOutboundQueue.campaignId, camp.id), eq(schema.whatsappOutboundQueue.status, "cancelled")))
      .returning({ id: schema.whatsappOutboundQueue.id });
    encolados += reanudadas.length;
  }
  for (const d of destinatarios) {
    const primerNombre = (d.firstName && !esValorCifrado(d.firstName) ? d.firstName : d.displayName.split(/\s+/)[0]) || "vecino";
    const colonia = d.colony && !esValorCifrado(d.colony) ? d.colony : "";
    const texto = renderizarPlantilla(camp.messageTemplate, {
      nombre: primerNombre,
      nombre_completo: d.displayName,
      municipio: d.municipalityName ?? "",
      colonia
    });

    const { encolado, queueId } = await encolarMensajeWhatsapp({
      telefono: d.phone!,
      mensaje: texto,
      idempotencyKey: `campaign:${camp.id}:contact:${d.id}`,
      priority: 5,
      accountId: cuenta.id,
      campaignId: camp.id,
      contactId: d.id,
      scheduledFor: saleA
    });

    if (encolado) {
      encolados += 1;
      await db
        .insert(dispatchLog)
        .values({
          campaignId: camp.id,
          recipientType: "contact",
          recipientId: d.id,
          periodKey: camp.id,
          outboundQueueId: queueId
        })
        .onConflictDoNothing();
    }
  }

  await db
    .update(campaigns)
    .set({
      status: encolados > 0 ? "enviando" : "completada",
      totalTargeted: destinatarios.length,
      approvedByUserId: actor.actorId,
      approvedAt: new Date(),
      updatedAt: new Date()
    })
    .where(eq(campaigns.id, camp.id));

  await auditar(actor, "whatsapp.campaign_approve", "whatsapp_campaign", camp.id, {
    totalTargeted: destinatarios.length,
    encolados
  });

  return { ok: true as const, encolados, totalTargeted: destinatarios.length };
}

export async function pausarOCancelarCampana(
  actor: ActorContext,
  alcance: UserNetworkScope,
  campaignId: string,
  nuevoEstado: "pausada" | "cancelada"
) {
  if (!alcance.isAdmin) return fallo(403, "forbidden", "Solo administración puede detener campañas.");
  if (!esUuid(campaignId)) return fallo(404, "not_found", "Campaña no encontrada.");
  const db = getDatabaseClient();
  const [camp] = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.id, campaignId),
        alcance.isMaster ? undefined : alcance.adminMunicipalityId ? eq(campaigns.municipalityId, alcance.adminMunicipalityId) : sql`false`
      )
    )
    .limit(1);
  if (!camp) return fallo(404, "not_found", "Campaña no encontrada.");

  await db.transaction(async (tx) => {
    await tx.update(campaigns).set({ status: nuevoEstado, updatedAt: new Date() }).where(eq(campaigns.id, camp.id));
    await tx
      .update(queue)
      .set({ status: "cancelled" })
      .where(and(eq(queue.campaignId, camp.id), eq(queue.status, "pending")));
  });

  await auditar(actor, "whatsapp.campaign_pause", "whatsapp_campaign", camp.id, { estado: nuevoEstado });
  return { ok: true as const };
}

export async function listarCampanasWhatsapp(alcance: UserNetworkScope) {
  if (!alcance.isAdmin) return [];
  const db = getDatabaseClient();
  const filas = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      kind: campaigns.kind,
      status: campaigns.status,
      messageTemplate: campaigns.messageTemplate,
      totalTargeted: campaigns.totalTargeted,
      totalSent: campaigns.totalSent,
      totalFailed: campaigns.totalFailed,
      municipalityName: schema.municipalities.name,
      createdAt: campaigns.createdAt
    })
    .from(campaigns)
    .leftJoin(schema.municipalities, eq(campaigns.municipalityId, schema.municipalities.id))
    .where(
      alcance.isMaster
        ? undefined
        : alcance.adminMunicipalityId
          ? eq(campaigns.municipalityId, alcance.adminMunicipalityId)
          : sql`false`
    )
    .orderBy(desc(campaigns.createdAt))
    .limit(40);

  return filas.map((f) => ({ ...f, createdAt: f.createdAt.toISOString() }));
}

// -----------------------------------------------------------------------------
// 7. Reglas automáticas (cumpleaños, conmemorativos, alertas de agenda y stock)
// -----------------------------------------------------------------------------

export async function asegurarReglasPorOmision() {
  const db = getDatabaseClient();
  const existentes = await db.select({ id: rules.id }).from(rules).limit(1);
  if (existentes.length > 0) return;

  for (const r of REGLAS_POR_OMISION) {
    await db.insert(rules).values({
      kind: r.kind,
      name: r.name,
      messageTemplate: r.messageTemplate,
      month: r.month,
      day: r.day,
      sendHour: r.sendHour,
      enabled: r.enabled
    });
  }
}

export async function listarReglasWhatsapp(alcance: UserNetworkScope) {
  if (!alcance.isAdmin) return [];
  await asegurarReglasPorOmision();
  const db = getDatabaseClient();
  const filas = await db
    .select({
      id: rules.id,
      kind: rules.kind,
      name: rules.name,
      messageTemplate: rules.messageTemplate,
      month: rules.month,
      day: rules.day,
      sendHour: rules.sendHour,
      enabled: rules.enabled,
      municipalityId: rules.municipalityId,
      municipalityName: schema.municipalities.name
    })
    .from(rules)
    .leftJoin(schema.municipalities, eq(rules.municipalityId, schema.municipalities.id))
    .where(
      alcance.isMaster
        ? undefined
        : alcance.adminMunicipalityId
          ? or(eq(rules.municipalityId, alcance.adminMunicipalityId), isNull(rules.municipalityId))
          : sql`false`
    )
    .orderBy(rules.kind, rules.month, rules.day, rules.name);

  return filas;
}

export async function crearReglaWhatsapp(
  actor: ActorContext,
  alcance: UserNetworkScope,
  datos: {
    kind: "cumpleanos" | "fecha_conmemorativa" | "agenda_diaria" | "incidencias_rezagadas" | "stock_bajo";
    name: string;
    messageTemplate: string;
    month?: number | null | undefined;
    day?: number | null | undefined;
    sendHour: number;
    enabled: boolean;
  }
) {
  if (!alcance.isAdmin) return fallo(403, "forbidden", "Solo administración puede crear reglas automáticas.");
  const name = datos.name.trim();
  const messageTemplate = datos.messageTemplate.trim();
  if (!name || !messageTemplate) return fallo(400, "datos_incompletos", "Escribe el nombre y el mensaje de la regla.");
  if (datos.kind === "fecha_conmemorativa" && (!datos.month || !datos.day)) {
    return fallo(400, "fecha_requerida", "Indica el día y el mes de la fecha conmemorativa.");
  }

  const db = getDatabaseClient();
  const [creada] = await db
    .insert(rules)
    .values({
      kind: datos.kind,
      name,
      messageTemplate,
      month: datos.month ?? null,
      day: datos.day ?? null,
      sendHour: datos.sendHour,
      enabled: datos.enabled,
      municipalityId: alcance.isMaster ? null : alcance.adminMunicipalityId,
      createdByUserId: actor.actorId
    })
    .returning({ id: rules.id });

  await auditar(actor, "whatsapp.rule_create", "whatsapp_automation_rule", creada!.id, {
    kind: datos.kind,
    enabled: datos.enabled
  });
  return { ok: true as const, id: creada!.id };
}

export async function actualizarReglaWhatsapp(
  actor: ActorContext,
  alcance: UserNetworkScope,
  ruleId: string,
  cambios: { enabled?: boolean | undefined; messageTemplate?: string | undefined; sendHour?: number | undefined }
) {
  if (!alcance.isAdmin) return fallo(403, "forbidden", "Solo administración puede modificar reglas automáticas.");
  if (!esUuid(ruleId)) return fallo(404, "not_found", "Regla no encontrada.");

  const db = getDatabaseClient();
  const [existente] = await db
    .select()
    .from(rules)
    .where(
      and(
        eq(rules.id, ruleId),
        alcance.isMaster ? undefined : alcance.adminMunicipalityId ? eq(rules.municipalityId, alcance.adminMunicipalityId) : sql`false`
      )
    )
    .limit(1);
  if (!existente) return fallo(404, "not_found", "Regla no encontrada.");

  const set: Partial<typeof rules.$inferInsert> = { updatedAt: new Date() };
  if (cambios.enabled !== undefined) set.enabled = cambios.enabled;
  if (cambios.messageTemplate !== undefined && cambios.messageTemplate.trim()) set.messageTemplate = cambios.messageTemplate.trim();
  if (cambios.sendHour !== undefined && cambios.sendHour >= 0 && cambios.sendHour <= 23) set.sendHour = cambios.sendHour;

  await db.update(rules).set(set).where(eq(rules.id, existente.id));
  await auditar(actor, "whatsapp.rule_update", "whatsapp_automation_rule", existente.id, {
    enabled: set.enabled ?? existente.enabled
  });
  return { ok: true as const };
}

// -----------------------------------------------------------------------------
// 8. Motor de alertas operativas y conmemorativos (ejecutado por el worker)
// -----------------------------------------------------------------------------

export async function encolarAlertaIncidenciaNueva(entrada: {
  reportId: string;
  titulo: string;
  categoria: string;
  status: string;
  municipalityId: string;
  autorUserId: string;
}) {
  const esEmergencia = entrada.categoria === "emergencia";
  const esPorAceptar = entrada.status === "pendiente";
  if (!esEmergencia && !esPorAceptar) return 0;

  const db = getDatabaseClient();
  const ahora = new Date();

  // Destinatarios con WhatsApp verificado en el municipio (o maestro para emergencias).
  const candidatos = await db
    .select({
      id: schema.userProfiles.id,
      phone: schema.userProfiles.phone,
      roleKey: schema.roles.key,
      isMaster: schema.userProfiles.isMasterAdmin,
      municipalityId: schema.userProfiles.municipalityId,
      prefs: schema.userProfiles.whatsappAlertPrefs
    })
    .from(schema.userProfiles)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.userProfiles.roleId))
    .where(
      and(
        eq(schema.userProfiles.status, "active"),
        isNotNull(schema.userProfiles.whatsappVerifiedPhoneHash),
        isNotNull(schema.userProfiles.phone),
        or(eq(schema.userProfiles.municipalityId, entrada.municipalityId), eq(schema.userProfiles.isMasterAdmin, true))
      )
    );

  let enviados = 0;
  const enlace = esEmergencia
    ? `${urlBaseDeLaApp()}/mapa?incidencia=${entrada.reportId}`
    : `${urlBaseDeLaApp()}/admin-incidencias?por_aceptar=1`;

  for (const u of candidatos) {
    if (u.id === entrada.autorUserId) continue;
    if (!["admin", "direction", "territorial_coordinator"].includes(u.roleKey)) continue;
    if (!u.phone || esValorCifrado(u.phone)) continue;

    const prefs = normalizarPreferenciasAlerta(u.prefs);
    if (esEmergencia && !prefs.emergencias) continue;
    if (!esEmergencia && !prefs.incidenciasPorAceptar) continue;
    if (!estaEnHorarioPermitido(ahora, prefs, esEmergencia)) continue;

    // Verificamos alcance real: que quien recibe la alerta realmente mande sobre el autor o su municipio.
    const alcance = await resolveUserNetworkScope(u.id);
    const tieneAlcance =
      alcance.isMaster ||
      (alcance.isAdmin && alcance.adminMunicipalityId === entrada.municipalityId) ||
      (alcance.commandUserIds ?? []).includes(entrada.autorUserId);
    if (!tieneAlcance) continue;

    const texto = esEmergencia
      ? `🚨 *EMERGENCIA en territorio*\n${entrada.titulo}\nVer en mapa: ${enlace}`
      : `🔔 *Nuevo aviso por aceptar*\nCategoría: ${entrada.categoria}\n${entrada.titulo}\nRevisar: ${enlace}`;

    const r = await encolarMensajeWhatsapp({
      telefono: u.phone,
      mensaje: texto,
      idempotencyKey: `alerta-incidencia:${entrada.reportId}:user:${u.id}`,
      priority: esEmergencia ? 1 : 3,
      userProfileId: u.id
    });
    if (r.encolado) enviados += 1;
  }

  return enviados;
}

/**
 * Un vecino que no es del equipo pide hablar con alguien o reporta una emergencia por WhatsApp. Se
 * avisa a quien puede atender esa conversación: el maestro y, si se sabe su municipio, la
 * administración de ese municipio. El aviso no lleva lo que escribió el vecino, solo el enlace a la
 * conversación. Devuelve cuántos avisos quedaron en la cola (0 si nadie tiene su WhatsApp ligado).
 */
export async function encolarAvisoMensajeCiudadano(entrada: {
  conversationId: string;
  municipalityId: string | null;
  emergencia: boolean;
}): Promise<number> {
  const db = getDatabaseClient();
  const quienes = await db
    .select({
      id: schema.userProfiles.id,
      phone: schema.userProfiles.phone,
      verified: schema.userProfiles.whatsappVerifiedPhoneHash,
      prefs: schema.userProfiles.whatsappAlertPrefs
    })
    .from(schema.userProfiles)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.userProfiles.roleId))
    .where(
      and(
        eq(schema.userProfiles.status, "active"),
        or(
          eq(schema.userProfiles.isMasterAdmin, true),
          entrada.municipalityId
            ? and(eq(schema.roles.key, "admin"), eq(schema.userProfiles.municipalityId, entrada.municipalityId))
            : sql`false`
        )
      )
    );

  const texto = [
    entrada.emergencia ? "🚨 *Un vecino reporta una EMERGENCIA por WhatsApp.*" : "💬 *Un vecino pide hablar con alguien del equipo por WhatsApp.*",
    `Ábrelo y respóndele: ${urlBaseDeLaApp()}/whatsapp?conv=${entrada.conversationId}`
  ].join("\n");

  let encolados = 0;
  for (const p of quienes) {
    if (!p.verified || !p.phone || esValorCifrado(p.phone)) continue;
    const prefs = normalizarPreferenciasAlerta(p.prefs);
    if (entrada.emergencia ? !prefs.emergencias : !prefs.mensajesUrgentes) continue;
    const r = await encolarMensajeWhatsapp({
      telefono: p.phone,
      mensaje: texto,
      // Un aviso por conversación y por hora: si el vecino insiste, no se repite a cada mensaje.
      idempotencyKey: `aviso-ciudadano:${entrada.conversationId}:${entrada.emergencia ? "emergencia" : "humano"}:${p.id}:${new Date().toISOString().slice(0, 13)}`,
      priority: entrada.emergencia ? 1 : 2,
      userProfileId: p.id,
      ...(entrada.emergencia ? {} : { scheduledFor: siguienteMomentoPermitido(new Date(), prefs) })
    });
    if (r.encolado) encolados++;
  }
  return encolados;
}

/**
 * Quien pidió la baja no recibe ni lo que ya estaba en la cola: se cancela todo lo pendiente para su
 * ficha y para su número (campañas, cumpleaños, avisos). Devuelve cuántos mensajes se cancelaron.
 */
export async function cancelarPendientesPorBaja(entrada: { contactId: string | null; huellasTelefono: string[] }): Promise<number> {
  const q = schema.whatsappOutboundQueue;
  const destinatario = [
    entrada.contactId ? eq(q.contactId, entrada.contactId) : undefined,
    entrada.huellasTelefono.length ? inArray(q.recipientPhoneHash, entrada.huellasTelefono) : undefined
  ].filter((c): c is SQL => Boolean(c));
  if (!destinatario.length) return 0;
  const canceladas = await getDatabaseClient()
    .update(q)
    .set({ status: "cancelled", lastError: "El destinatario pidió la baja." })
    .where(and(eq(q.status, "pending"), or(...destinatario)))
    .returning({ id: q.id });
  return canceladas.length;
}

export async function encolarAlertaSolicitudBrigada(entrada: {
  solicitudUserId: string;
  nombreSolicitante: string;
  anfitrionUserId: string;
  equipoNombre?: string | null | undefined;
}) {
  const db = getDatabaseClient();
  // El aviso va a quien puede decidir, con la misma regla que la web (admin-equipos): el líder de cada
  // equipo en que quedó la persona. Quien compartió su QR (anfitrionUserId) solo lo recibe si lidera
  // ese equipo; un brigadista o capturista no aprueba solicitudes.
  const lideres = await db
    .selectDistinct({
      id: schema.userProfiles.id,
      phone: schema.userProfiles.phone,
      verified: schema.userProfiles.whatsappVerifiedPhoneHash,
      prefs: schema.userProfiles.whatsappAlertPrefs
    })
    .from(schema.teamMembers)
    .innerJoin(schema.teams, eq(schema.teams.id, schema.teamMembers.teamId))
    .innerJoin(schema.userProfiles, eq(schema.userProfiles.id, schema.teams.leaderId))
    .where(and(eq(schema.teamMembers.userId, entrada.solicitudUserId), eq(schema.userProfiles.status, "active")));

  const codigoCorto = entrada.solicitudUserId.slice(0, 8);
  const texto = [
    `👋 *Nueva solicitud para tu equipo${entrada.equipoNombre ? ` (${entrada.equipoNombre})` : ""}*`,
    `Persona: *${entrada.nombreSolicitante}*`,
    "",
    `Responde *APROBAR ${codigoCorto}* para aceptarla o *RECHAZAR ${codigoCorto}* para descartarla.`,
    `También puedes revisarla en ${urlBaseDeLaApp()}/admin-equipos`
  ].join("\n");

  let enviados = 0;
  for (const lider of lideres) {
    if (!lider.verified || !lider.phone || esValorCifrado(lider.phone)) continue;
    if (!normalizarPreferenciasAlerta(lider.prefs).solicitudesBrigada) continue;
    const r = await encolarMensajeWhatsapp({
      telefono: lider.phone,
      mensaje: texto,
      idempotencyKey: `alerta-solicitud:${entrada.solicitudUserId}:user:${lider.id}`,
      priority: 3,
      userProfileId: lider.id
    });
    if (r.encolado) enviados++;
  }
  return enviados;
}

/**
 * Ejecuta las reglas programadas habilitadas para el momento actual en Jalisco:
 * - cumpleaños automáticos (`cumpleanos`),
 * - fechas conmemorativas (`fecha_conmemorativa`),
 * - recordatorios matutinos de Agenda (`agenda_diaria`),
 * - alertas de artículos por agotarse en Logística (`stock_bajo`).
 */
export async function procesarReglasProgramadas(ahora: Date = new Date()): Promise<{ encolados: number }> {
  await asegurarReglasPorOmision();
  const db = getDatabaseClient();
  const hoy = fechaEnJalisco(ahora);

  const activas = await db.select().from(rules).where(eq(rules.enabled, true));
  let encolados = 0;

  for (const regla of activas) {
    if (hoy.hora < regla.sendHour || hoy.hora > 20) continue;

    if (regla.kind === "cumpleanos") {
      const ciudadanos = await db
        .select({
          id: schema.contacts.id,
          displayName: schema.contacts.displayName,
          firstName: schema.contacts.firstName,
          phone: schema.contacts.phone,
          birthDate: schema.contacts.birthDate,
          municipalityName: schema.municipalities.name
        })
        .from(schema.contacts)
        .leftJoin(schema.municipalities, eq(schema.contacts.municipalityId, schema.municipalities.id))
        .where(
          and(
            eq(schema.contacts.status, "active"),
            isNotNull(schema.contacts.birthDate),
            isNotNull(schema.contacts.phone),
            isNull(schema.contacts.whatsappOptOutAt),
            regla.municipalityId ? eq(schema.contacts.municipalityId, regla.municipalityId) : undefined
          )
        );

      for (const c of ciudadanos) {
        if (!c.phone || esValorCifrado(c.phone)) continue;
        if (!esCumpleanosHoy(c.birthDate, ahora)) continue;

        const periodKey = String(hoy.anio);
        const clave = `rule:${regla.id}:contact:${c.id}:${periodKey}`;
        const nombre = (c.firstName && !esValorCifrado(c.firstName) ? c.firstName : c.displayName.split(/\s+/)[0]) || "vecino";
        const mensaje = renderizarPlantilla(regla.messageTemplate, {
          nombre,
          nombre_completo: c.displayName,
          municipio: c.municipalityName ?? ""
        });

        const { encolado, queueId } = await encolarMensajeWhatsapp({
          telefono: c.phone,
          mensaje,
          idempotencyKey: clave,
          priority: 4,
          ruleId: regla.id,
          contactId: c.id
        });
        if (encolado) {
          encolados += 1;
          await db
            .insert(dispatchLog)
            .values({ ruleId: regla.id, recipientType: "contact", recipientId: c.id, periodKey, outboundQueueId: queueId })
            .onConflictDoNothing();
        }
      }
    } else if (regla.kind === "fecha_conmemorativa" && regla.month === hoy.mes && regla.day === hoy.dia) {
      const ciudadanos = await db
        .select({
          id: schema.contacts.id,
          displayName: schema.contacts.displayName,
          firstName: schema.contacts.firstName,
          phone: schema.contacts.phone,
          municipalityName: schema.municipalities.name
        })
        .from(schema.contacts)
        .leftJoin(schema.municipalities, eq(schema.contacts.municipalityId, schema.municipalities.id))
        .where(
          and(
            eq(schema.contacts.status, "active"),
            isNotNull(schema.contacts.phone),
            isNull(schema.contacts.whatsappOptOutAt),
            regla.municipalityId ? eq(schema.contacts.municipalityId, regla.municipalityId) : undefined
          )
        )
        .limit(2000);

      for (const c of ciudadanos) {
        if (!c.phone || esValorCifrado(c.phone)) continue;
        const periodKey = hoy.claveDia;
        const nombre = (c.firstName && !esValorCifrado(c.firstName) ? c.firstName : c.displayName.split(/\s+/)[0]) || "vecino";
        const mensaje = renderizarPlantilla(regla.messageTemplate, {
          nombre,
          nombre_completo: c.displayName,
          municipio: c.municipalityName ?? ""
        });

        const { encolado, queueId } = await encolarMensajeWhatsapp({
          telefono: c.phone,
          mensaje,
          idempotencyKey: `rule:${regla.id}:contact:${c.id}:${periodKey}`,
          priority: 5,
          ruleId: regla.id,
          contactId: c.id
        });
        if (encolado) {
          encolados += 1;
          await db
            .insert(dispatchLog)
            .values({ ruleId: regla.id, recipientType: "contact", recipientId: c.id, periodKey, outboundQueueId: queueId })
            .onConflictDoNothing();
        }
      }
    } else if (regla.kind === "agenda_diaria") {
      const usuarios = await db
        .select({
          id: schema.userProfiles.id,
          displayName: schema.userProfiles.displayName,
          phone: schema.userProfiles.phone,
          prefs: schema.userProfiles.whatsappAlertPrefs
        })
        .from(schema.userProfiles)
        .where(
          and(
            eq(schema.userProfiles.status, "active"),
            isNotNull(schema.userProfiles.whatsappVerifiedPhoneHash),
            isNotNull(schema.userProfiles.phone)
          )
        );

      for (const u of usuarios) {
        if (!u.phone || esValorCifrado(u.phone)) continue;
        const prefs = normalizarPreferenciasAlerta(u.prefs);
        if (!prefs.agendaDiaria || !estaEnHorarioPermitido(ahora, prefs, false)) continue;

        const alcance = await resolveUserNetworkScope(u.id);
        const rec = await recordatoriosDe(alcance, ahora).catch(() => null);
        if (!rec || rec.totalVencidas + rec.totalProximas === 0) continue;

        const resumen = `${rec.totalVencidas} actividad(es) vencida(s) y ${rec.totalProximas} próxima(s) en las siguientes 24 h`;
        const mensaje = renderizarPlantilla(regla.messageTemplate, {
          nombre: u.displayName.split(/\s+/)[0] || u.displayName,
          resumen,
          enlace: `${urlBaseDeLaApp()}/equipo`
        });

        const { encolado, queueId } = await encolarMensajeWhatsapp({
          telefono: u.phone,
          mensaje,
          idempotencyKey: `rule:${regla.id}:user:${u.id}:${hoy.claveDia}`,
          priority: 3,
          ruleId: regla.id,
          userProfileId: u.id
        });
        if (encolado) {
          encolados += 1;
          await db
            .insert(dispatchLog)
            .values({ ruleId: regla.id, recipientType: "user", recipientId: u.id, periodKey: hoy.claveDia, outboundQueueId: queueId })
            .onConflictDoNothing();
        }
      }
    } else if (regla.kind === "stock_bajo") {
      const agotandose = await db
        .select({
          id: schema.inventoryItems.id,
          name: schema.inventoryItems.name,
          quantity: schema.inventoryItems.quantity,
          minQuantity: schema.inventoryItems.minQuantity,
          warehouseName: schema.warehouses.name,
          municipalityId: schema.warehouses.municipalityId,
          municipalityName: schema.municipalities.name
        })
        .from(schema.inventoryItems)
        .innerJoin(schema.warehouses, eq(schema.inventoryItems.warehouseId, schema.warehouses.id))
        .innerJoin(schema.municipalities, eq(schema.warehouses.municipalityId, schema.municipalities.id))
        .where(
          and(
            isNull(schema.inventoryItems.archivedAt),
            isNotNull(schema.inventoryItems.minQuantity),
            lte(schema.inventoryItems.quantity, schema.inventoryItems.minQuantity)
          )
        );

      for (const art of agotandose) {
        const destinatarios = await db
          .select({
            id: schema.userProfiles.id,
            phone: schema.userProfiles.phone,
            prefs: schema.userProfiles.whatsappAlertPrefs
          })
          .from(schema.userProfiles)
          .innerJoin(schema.roles, eq(schema.roles.id, schema.userProfiles.roleId))
          .where(
            and(
              eq(schema.userProfiles.status, "active"),
              isNotNull(schema.userProfiles.whatsappVerifiedPhoneHash),
              isNotNull(schema.userProfiles.phone),
              inArray(schema.roles.key, ["admin", "direction"]),
              or(eq(schema.userProfiles.municipalityId, art.municipalityId), eq(schema.userProfiles.isMasterAdmin, true))
            )
          );

        for (const u of destinatarios) {
          if (!u.phone || esValorCifrado(u.phone)) continue;
          const prefs = normalizarPreferenciasAlerta(u.prefs);
          if (!prefs.stockBajo || !estaEnHorarioPermitido(ahora, prefs, false)) continue;

          const periodKey = `${hoy.claveDia}:${art.id}`;
          const resumen = `${art.name} en ${art.warehouseName} tiene ${art.quantity} unidad(es) (mínimo ${art.minQuantity})`;
          const mensaje = renderizarPlantilla(regla.messageTemplate, {
            municipio: art.municipalityName,
            resumen,
            enlace: `${urlBaseDeLaApp()}/logistica`
          });

          const { encolado, queueId } = await encolarMensajeWhatsapp({
            telefono: u.phone,
            mensaje,
            idempotencyKey: `rule:${regla.id}:user:${u.id}:${periodKey}`,
            priority: 3,
            ruleId: regla.id,
            userProfileId: u.id
          });
          if (encolado) {
            encolados += 1;
            await db
              .insert(dispatchLog)
              .values({ ruleId: regla.id, recipientType: "user", recipientId: u.id, periodKey, outboundQueueId: queueId })
              .onConflictDoNothing();
          }
        }
      }
    }
  }

  return { encolados };
}

/** Estado WhatsApp de un ciudadano para su ficha (`/crm/contacts/[id]`). */
export async function estadoWhatsappDeCiudadano(alcance: UserNetworkScope, contactId: string) {
  if (!esUuid(contactId) || !(await veCiudadano(alcance, contactId))) return null;
  const db = getDatabaseClient();
  const [c] = await db
    .select({
      optIn: schema.contacts.whatsappOptIn,
      optOutAt: schema.contacts.whatsappOptOutAt,
      lastInboundAt: schema.contacts.whatsappLastInboundAt
    })
    .from(schema.contacts)
    .where(eq(schema.contacts.id, contactId))
    .limit(1);
  if (!c) return null;

  const [conv] = await db
    .select({ id: convs.id, unreadCount: convs.unreadCount })
    .from(convs)
    .where(and(eq(convs.channel, "whatsapp"), eq(convs.contactId, contactId)))
    .limit(1);

  return {
    optIn: c.optIn,
    dioBaja: Boolean(c.optOutAt),
    ultimaInteraccion: c.lastInboundAt ? c.lastInboundAt.toISOString() : null,
    conversationId: conv?.id ?? null,
    unreadCount: conv?.unreadCount ?? 0
  };
}

/** Utilidad compartida para descifrar de forma segura cualquier mensaje en el worker. */
export function descifrarSeguro(valor: string | null | undefined): string {
  if (!valor) return "";
  const d = decryptData(valor);
  return !d || esValorCifrado(d) ? "" : d;
}
