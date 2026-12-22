import "dotenv/config";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { Boom } from "@hapi/boom";
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket
} from "@whiskeysockets/baileys";
import { eq, sql } from "drizzle-orm";
import pino from "pino";

import { loadAppEnv } from "../../packages/config/index.js";
import {
  closePgPool,
  createDatabaseClient,
  createPgPool,
  decryptData,
  esValorCifrado,
  huellaDeTelefono,
  schema
} from "../../packages/shared/database/index.js";

import { motivoParaNoEnviar } from "./antes-de-enviar.js";

/**
 * Worker de WhatsApp para Jalisco OS (`pnpm whatsapp:worker` / servicio `whatsapp-worker` en Docker).
 *
 * - Soporta **Baileys (QR gratuito)** como proveedor rápido inmediato, **Meta WhatsApp Cloud API**
 *   cuando se cambie `WHATSAPP_PROVIDER=meta`, y **mock** para pruebas.
 * - Mantiene el QR y estado de conexión actualizados en `whatsapp_accounts` para escanear desde `/whatsapp`.
 * - Reenvía mensajes entrantes (texto, notas de voz, fotos y ubicación GPS) a `web` por el puente interno
 *   firmado con HMAC (`POST /api/whatsapp/interno/entrante`).
 * - Despacha `whatsapp_outbound_queue` con `FOR UPDATE SKIP LOCKED`, tope diario anti-baneo, ritmo humano
 *   aleatorio en campañas (6–14 s) y reintentos con backoff exponencial.
 * - Dispara cada minuto las reglas programadas (cumpleaños, fechas conmemorativas, agenda matutina y stock bajo).
 */

const env = loadAppEnv();
const pool = createPgPool(env.private.DATABASE_URL);
const db = createDatabaseClient(pool);
const logger = pino({ level: process.env.WHATSAPP_LOG_LEVEL || "warn" });

const WORKER_ID = `wa-worker-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
const WEB_INTERNAL_URL = (process.env.WHATSAPP_INTERNAL_WEB_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const AUTH_DIR = path.resolve(env.private.WHATSAPP_AUTH_DIR);
const UPLOADS_DIR = path.resolve(process.env.WHATSAPP_UPLOADS_DIR || "apps/web/public/uploads");
const INTERNAL_SECRET = crypto
  .createHmac("sha256", env.private.DATABASE_ENCRYPTION_KEY)
  .update("jalisco-os:whatsapp-worker:v1")
  .digest("hex");

let sock: WASocket | null = null;
let conectando = false;
let desconectadoManualmente = false;
let ultimoEnvioMasivoEn = 0;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tieneSesionGuardada(): Promise<boolean> {
  try {
    await fs.access(path.join(AUTH_DIR, "creds.json"));
    return true;
  } catch {
    return false;
  }
}

function jidATelefono10(jid: string | null | undefined): string | null {
  // Un LID («…@lid») es un identificador anónimo de WhatsApp, no un teléfono: sus dígitos no sirven.
  if (!jid || jid.endsWith("@lid")) return null;
  const sinSufijo = jid.split("@")[0]?.split(":")[0] ?? "";
  const digitos = sinSufijo.replace(/\D/g, "");
  if (digitos.length === 13 && digitos.startsWith("521")) return digitos.slice(3);
  if (digitos.length === 12 && digitos.startsWith("52")) return digitos.slice(2);
  if (digitos.length >= 10 && digitos.length <= 15) return digitos;
  return null;
}

/**
 * Por dónde responderle a cada teléfono: el mismo JID por el que escribió (también si es un LID). Así la
 * respuesta llega al chat correcto aunque WhatsApp ya no muestre su número en `remoteJid`.
 */
const jidDeRespuesta = new Map<string, string>();

/**
 * Baileys 7: muchos chats llegan con `remoteJid` «<lid>@lid» y el teléfono real va en `remoteJidAlt`
 * (o en el mapa LID→teléfono de la sesión). Tomar los dígitos del LID como teléfono hacía que un miembro
 * vinculado no se reconociera, que BAJA no encontrara la ficha y que VINCULAR guardara el LID como su
 * número. Sin teléfono legible no se procesa el mensaje.
 */
async function remitenteDelMensaje(m: WAMessage): Promise<{ telefono: string; jid: string } | null> {
  const remoteJid = m.key.remoteJid;
  if (!remoteJid) return null;
  if (remoteJid.endsWith("@lid")) {
    let alterno: string | null = m.key.remoteJidAlt ?? null;
    if (!alterno && sock) {
      alterno = await sock.signalRepository.lidMapping.getPNForLID(remoteJid).catch(() => null);
    }
    const telefono = jidATelefono10(alterno);
    return telefono ? { telefono, jid: remoteJid } : null;
  }
  const telefono = jidATelefono10(remoteJid);
  return telefono ? { telefono, jid: remoteJid } : null;
}

/** JID para escribirle a un teléfono que no ha escrito antes en esta sesión del worker. */
async function jidParaEnviar(telefono: string): Promise<string> {
  const clave = jidATelefono10(telefono);
  const conocido = clave ? jidDeRespuesta.get(clave) : undefined;
  if (conocido) return conocido;
  const digitos = telefono.replace(/\D/g, "");
  if (sock && digitos.length === 10) {
    // En México WhatsApp usa hoy «52» + 10 dígitos; el «521» viejo ya no siempre existe.
    try {
      const [r] = (await sock.onWhatsApp(`52${digitos}`)) ?? [];
      if (r?.exists && r.jid) {
        jidDeRespuesta.set(digitos, r.jid);
        return r.jid;
      }
    } catch (err) {
      logger.warn({ err }, "[whatsapp-worker] No se pudo consultar el JID; se usa el formato de respaldo");
    }
  }
  return telefonoAJid(telefono);
}

function telefonoAJid(telefono: string): string {
  const digitos = telefono.replace(/\D/g, "");
  if (digitos.length === 10) return `521${digitos}@s.whatsapp.net`;
  return `${digitos}@s.whatsapp.net`;
}

function telefonoParaMeta(telefono: string): string {
  const digitos = telefono.replace(/\D/g, "");
  if (digitos.length === 10) return `52${digitos}`;
  if (digitos.length === 13 && digitos.startsWith("521")) return `52${digitos.slice(3)}`;
  return digitos;
}

async function asegurarCuenta() {
  const [existente] = await db.select().from(schema.whatsappAccounts).orderBy(schema.whatsappAccounts.createdAt).limit(1);
  if (existente) {
    if (existente.provider !== env.private.WHATSAPP_PROVIDER) {
      const [actualizada] = await db
        .update(schema.whatsappAccounts)
        .set({
          provider: env.private.WHATSAPP_PROVIDER,
          status: "disconnected",
          qrText: null,
          command: null,
          lastError: null,
          updatedAt: new Date()
        })
        .where(eq(schema.whatsappAccounts.id, existente.id))
        .returning();
      console.log(
        `[whatsapp-worker] Proveedor actualizado automáticamente: ${existente.provider} -> ${env.private.WHATSAPP_PROVIDER}`
      );
      return actualizada ?? existente;
    }
    return existente;
  }
  const [creada] = await db
    .insert(schema.whatsappAccounts)
    .values({
      label: "WhatsApp Principal · Jalisco OS",
      provider: env.private.WHATSAPP_PROVIDER,
      status: "disconnected",
      dailyLimit: env.private.WHATSAPP_DAILY_LIMIT
    })
    .returning();
  return creada!;
}

async function actualizarCuenta(accountId: string, valores: Partial<typeof schema.whatsappAccounts.$inferInsert>) {
  await db
    .update(schema.whatsappAccounts)
    .set({ ...valores, updatedAt: new Date() })
    .where(eq(schema.whatsappAccounts.id, accountId));
}

async function notificarEntranteAWeb(payload: Record<string, unknown>) {
  const r = await fetch(`${WEB_INTERNAL_URL}/api/whatsapp/interno/entrante`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-whatsapp-internal-secret": INTERNAL_SECRET
    },
    body: JSON.stringify(payload)
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`Error del servidor web (${r.status}): ${txt.slice(0, 200)}`);
  }
}

async function ejecutarReglasProgramadasEnWeb() {
  try {
    await fetch(`${WEB_INTERNAL_URL}/api/whatsapp/interno/reglas`, {
      method: "POST",
      headers: { "x-whatsapp-internal-secret": INTERNAL_SECRET }
    });
  } catch {
    /* web reiniciando: se vuelve a intentar en 60 s */
  }
}

async function procesarMensajeBaileys(accountId: string, m: WAMessage) {
  if (!m.message || m.key.fromMe) return;
  const remoteJid = m.key.remoteJid;
  // Ignorar grupos, estados y difusiones: el bot solo atiende chats directos 1-a-1.
  if (!remoteJid || remoteJid.endsWith("@g.us") || remoteJid === "status@broadcast") return;

  const remitente = await remitenteDelMensaje(m);
  if (!remitente) {
    logger.warn("[whatsapp-worker] Mensaje sin teléfono legible (LID sin número asociado); se omite");
    return;
  }
  const fromPhone = remitente.telefono;
  jidDeRespuesta.set(fromPhone, remitente.jid);

  const msg = m.message;
  const text =
    msg.conversation ??
    msg.extendedTextMessage?.text ??
    msg.imageMessage?.caption ??
    msg.documentMessage?.caption ??
    msg.buttonsResponseMessage?.selectedDisplayText ??
    msg.listResponseMessage?.title ??
    "";

  let messageType: "text" | "audio" | "image" | "document" | "location" | "interactive" = "text";
  let mediaFileName: string | undefined;
  let mediaSizeBytes: number | undefined;
  let mediaBase64: string | undefined;
  let mediaMimeType: string | undefined;
  let latitude: number | undefined;
  let longitude: number | undefined;

  if (msg.locationMessage) {
    messageType = "location";
    latitude = msg.locationMessage.degreesLatitude ?? undefined;
    longitude = msg.locationMessage.degreesLongitude ?? undefined;
  } else if (msg.audioMessage) {
    messageType = "audio";
    try {
      const buf = await downloadMediaMessage(m, "buffer", {});
      if (buf && buf.length <= 8 * 1024 * 1024) {
        mediaBase64 = buf.toString("base64");
        mediaMimeType = msg.audioMessage.mimetype || "audio/ogg";
      }
    } catch (err) {
      logger.warn({ err }, "[whatsapp-worker] No se pudo descargar nota de voz");
    }
  } else if (msg.imageMessage) {
    messageType = "image";
    try {
      const buf = await downloadMediaMessage(m, "buffer", {});
      if (buf && buf.length <= 10 * 1024 * 1024) {
        await fs.mkdir(UPLOADS_DIR, { recursive: true });
        const mime = msg.imageMessage.mimetype || "image/jpeg";
        const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
        const nombreArchivo = `wa-${crypto.randomUUID()}.${ext}`;
        await fs.writeFile(path.join(UPLOADS_DIR, nombreArchivo), buf);
        mediaFileName = nombreArchivo;
        mediaSizeBytes = buf.length;
        mediaBase64 = buf.toString("base64");
        mediaMimeType = mime;
      }
    } catch (err) {
      logger.warn({ err }, "[whatsapp-worker] No se pudo descargar imagen");
    }
  }

  await notificarEntranteAWeb({
    fromPhone,
    text,
    providerMessageId: m.key.id ?? undefined,
    messageType,
    mediaFileName,
    mediaSizeBytes,
    mediaBase64,
    mediaMimeType,
    latitude,
    longitude,
    accountId
  });
}

async function iniciarBaileys(accountId: string) {
  if (conectando) return;
  conectando = true;
  desconectadoManualmente = false;

  try {
    await fs.mkdir(AUTH_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

    await actualizarCuenta(accountId, { status: "connecting", lastError: null, command: null });

    const s = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger)
      },
      logger,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false
    });
    sock = s;

    s.ev.on("creds.update", () => {
      void saveCreds();
    });

    s.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        await actualizarCuenta(accountId, {
          status: "qr",
          qrText: qr,
          qrUpdatedAt: new Date(),
          lastError: null
        });
        console.log("[whatsapp-worker] Nuevo código QR listo para escanear en /whatsapp.");
      }

      if (connection === "open") {
        const tel = jidATelefono10(s.user?.id);
        await actualizarCuenta(accountId, {
          status: "connected",
          qrText: null,
          connectedPhoneEncrypted: tel ?? null,
          connectedPhoneHash: tel ? huellaDeTelefono(tel) : null,
          lastError: null,
          lastHeartbeatAt: new Date()
        });
        console.log("[whatsapp-worker] ✅ WhatsApp conectado correctamente.");
      }

      if (connection === "close") {
        sock = null;
        const statusCode =
          lastDisconnect?.error instanceof Boom
            ? lastDisconnect.error.output.statusCode
            : (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const cerroSesion = statusCode === DisconnectReason.loggedOut;

        if (desconectadoManualmente || cerroSesion) {
          await actualizarCuenta(accountId, {
            status: "disconnected",
            qrText: null,
            lastError: cerroSesion ? "La sesión se cerró desde el celular. Pulsa «Conectar WhatsApp»." : null
          });
          if (cerroSesion) {
            await fs.rm(AUTH_DIR, { recursive: true, force: true }).catch(() => {});
          }
          return;
        }

        const requiereReinicioTrasQr = statusCode === DisconnectReason.restartRequired;
        if (!s.authState.creds.registered && !requiereReinicioTrasQr) {
          await actualizarCuenta(accountId, {
            status: "disconnected",
            qrText: null,
            lastError: "El código QR expiró sin escanearse. Pulsa «Conectar WhatsApp» cuando estés listo."
          });
          return;
        }

        await actualizarCuenta(accountId, {
          status: "connecting",
          lastError: `Reconectando tras corte (${statusCode ?? "red"})…`
        });
        setTimeout(() => {
          void iniciarBaileys(accountId);
        }, 5000);
      }
    });

    s.ev.on("messages.upsert", async (event) => {
      if (event.type !== "notify") return;
      for (const m of event.messages) {
        try {
          await procesarMensajeBaileys(accountId, m);
        } catch (err) {
          console.error("[whatsapp-worker] Error procesando mensaje:", err instanceof Error ? err.message : err);
        }
      }
    });
  } catch (err) {
    await actualizarCuenta(accountId, {
      status: "error",
      lastError: err instanceof Error ? err.message : "No se pudo iniciar WhatsApp."
    });
  } finally {
    conectando = false;
  }
}

async function enviarPorProveedor(provider: string, telefono: string, texto: string): Promise<string> {
  if (provider === "mock") {
    console.log(`[whatsapp-worker:mock] -> ${telefono.slice(-4)}: ${texto.slice(0, 80)}`);
    return `mock-${crypto.randomUUID()}`;
  }

  if (provider === "meta") {
    const token = env.private.WHATSAPP_META_ACCESS_TOKEN;
    const phoneId = env.private.WHATSAPP_META_PHONE_NUMBER_ID;
    if (!token || !phoneId) throw new Error("Faltan WHATSAPP_META_ACCESS_TOKEN o WHATSAPP_META_PHONE_NUMBER_ID.");
    const r = await fetch(`https://graph.facebook.com/v22.0/${phoneId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: telefonoParaMeta(telefono),
        type: "text",
        text: { body: texto }
      })
    });
    const d = (await r.json()) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    if (!r.ok) throw new Error(d.error?.message || `Meta HTTP ${r.status}`);
    return d.messages?.[0]?.id || `meta-${crypto.randomUUID()}`;
  }

  // Baileys (QR gratis)
  if (!sock) throw new Error("WhatsApp todavía no está conectado. Escanea el QR en /whatsapp.");
  const jid = await jidParaEnviar(telefono);
  const enviado = await sock.sendMessage(jid, { text: texto });
  return enviado?.key.id || `baileys-${crypto.randomUUID()}`;
}

/** Marca la campaña como completada si ya no le queda nada por mandar. */
async function cerrarCampanaSiYaNoQuedaNada(campaignId: string) {
  await db.execute(sql`
    UPDATE whatsapp_campaigns c
    SET status = 'completada', updated_at = now()
    WHERE c.id = ${campaignId}::uuid
      AND c.status = 'enviando'
      AND NOT EXISTS (
        SELECT 1 FROM whatsapp_outbound_queue q
        WHERE q.campaign_id = c.id AND q.status IN ('pending', 'processing')
      )
  `);
}

async function despacharColaSaliente(accountId: string, provider: string, dailyLimit: number) {
  if (provider === "baileys" && !sock) return;

  // Tope diario anti-bloqueo: solo para lo que el sistema manda por su cuenta (prioridad 3 a 5:
  // avisos, agenda, cumpleaños, campañas). Las respuestas a quien escribe (2) y las emergencias (1)
  // siempre salen y no gastan el cupo: contestarle a quien te escribe casi no arriesga la línea, y
  // antes, con el cupo gastado en campañas, el bot dejaba de contestar.
  const { rows: conteoRows } = await db.execute<{ enviados: number }>(sql`
    SELECT count(*)::int AS enviados
    FROM whatsapp_outbound_queue
    WHERE status = 'sent' AND priority >= 3 AND sent_at >= now() - interval '24 hours'
  `);
  const enviadosHoy = conteoRows[0]?.enviados ?? 0;

  // Tomar 1 mensaje listo con bloqueo transaccional SKIP LOCKED
  const { rows } = await db.execute<{
    id: string;
    priority: number;
    recipient_phone_encrypted: string;
    message_text_encrypted: string;
    recipient_phone_hash: string;
    contact_id: string | null;
    campaign_id: string | null;
    attempts: number;
  }>(sql`
    WITH siguiente AS (
      SELECT id
      FROM whatsapp_outbound_queue
      WHERE status = 'pending'
        AND scheduled_for <= now()
        AND (next_attempt_at IS NULL OR next_attempt_at <= now())
        AND (${enviadosHoy < dailyLimit} OR priority <= 2)
        -- Lo masivo (4-5) nunca sale en horario de silencio (21:00 a 08:00 en Jalisco), aunque se haya
        -- encolado sin hora.
        AND (priority < 4 OR extract(hour FROM now() AT TIME ZONE 'America/Mexico_City') BETWEEN 8 AND 20)
        -- Quien pidió la baja (o ya no está en el padrón) no recibe nada automático: se revisa abajo, antes
        -- de mandar, y se cancela en vez de quedarse para siempre en la cola.
      ORDER BY priority ASC, scheduled_for ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE whatsapp_outbound_queue q
    SET status = 'processing', locked_at = now(), locked_by = ${WORKER_ID}, attempts = attempts + 1
    FROM siguiente
    WHERE q.id = siguiente.id
    RETURNING q.id, q.priority, q.recipient_phone_encrypted, q.message_text_encrypted, q.recipient_phone_hash, q.contact_id,
      q.campaign_id, q.attempts
  `);

  const item = rows[0];
  if (!item) return;

  const telefono = decryptData(item.recipient_phone_encrypted);
  const texto = decryptData(item.message_text_encrypted);
  if (!telefono || !texto || esValorCifrado(telefono) || esValorCifrado(texto)) {
    await db
      .update(schema.whatsappOutboundQueue)
      .set({ status: "dead_letter", lastError: "No se pudo descifrar el destinatario o el texto." })
      .where(eq(schema.whatsappOutboundQueue.id, item.id));
    return;
  }

  // Última revisión: entre que se encoló y ahora, la ficha pudo darse de baja del padrón o alguien con
  // ese teléfono pudo responder BAJA. Entonces no sale: se cancela con su motivo.
  const motivo = await motivoParaNoEnviar(db, {
    priority: item.priority,
    contactId: item.contact_id,
    telefono,
    recipientPhoneHash: item.recipient_phone_hash
  });
  if (motivo) {
    await db
      .update(schema.whatsappOutboundQueue)
      .set({ status: "cancelled", lastError: motivo, lockedAt: null, lockedBy: null })
      .where(eq(schema.whatsappOutboundQueue.id, item.id));
    if (item.campaign_id) await cerrarCampanaSiYaNoQuedaNada(item.campaign_id);
    return;
  }

  // Ritmo humano anti-baneo para campañas y cumpleaños (6–14 segundos aleatorios entre mensajes)
  if (provider === "baileys" && item.priority >= 4) {
    const esperaMs = 6000 + crypto.randomInt(0, 8000);
    const transcurrido = Date.now() - ultimoEnvioMasivoEn;
    if (transcurrido < esperaMs) {
      await sleep(esperaMs - transcurrido);
    }
  }

  try {
    const providerMessageId = await enviarPorProveedor(provider, telefono, texto);
    if (item.priority >= 4) ultimoEnvioMasivoEn = Date.now();

    await db
      .update(schema.whatsappOutboundQueue)
      .set({
        status: "sent",
        sentAt: new Date(),
        providerMessageId,
        lastError: null
      })
      .where(eq(schema.whatsappOutboundQueue.id, item.id));

    if (item.campaign_id) {
      await db.execute(sql`
        UPDATE whatsapp_campaigns
        SET total_sent = total_sent + 1, updated_at = now()
        WHERE id = ${item.campaign_id}::uuid
      `);
      await cerrarCampanaSiYaNoQuedaNada(item.campaign_id);
    }
  } catch (err) {
    const motivo = err instanceof Error ? err.message : String(err);
    const agotado = item.attempts >= 4;
    const backoffMin = item.attempts === 1 ? 1 : item.attempts === 2 ? 5 : 15;
    await db
      .update(schema.whatsappOutboundQueue)
      .set({
        status: agotado ? "dead_letter" : "pending",
        nextAttemptAt: agotado ? null : new Date(Date.now() + backoffMin * 60 * 1000),
        lastError: motivo.slice(0, 400)
      })
      .where(eq(schema.whatsappOutboundQueue.id, item.id));

    if (agotado && item.campaign_id) {
      await db.execute(sql`
        UPDATE whatsapp_campaigns
        SET total_failed = total_failed + 1, updated_at = now()
        WHERE id = ${item.campaign_id}::uuid
      `);
    }
  }
}

/**
 * Devuelve a la cola lo que quedó «processing» por un worker que ya no existe (se reinició o se
 * redesplegó a mitad de un envío): antes ese mensaje se quedaba atorado para siempre y su campaña
 * en «enviando». Si el envío alcanzó a salir antes del corte, ese vecino lo recibe dos veces: es
 * preferible a que no lo reciba nunca.
 */
async function devolverAtoradosALaCola() {
  const { rows } = await db.execute<{ id: string }>(sql`
    UPDATE whatsapp_outbound_queue
    SET status = 'pending', locked_at = NULL, locked_by = NULL
    WHERE status = 'processing'
      AND (locked_by IS DISTINCT FROM ${WORKER_ID} OR locked_at < now() - interval '10 minutes')
    RETURNING id
  `);
  if (rows.length) logger.warn({ cantidad: rows.length }, "[whatsapp-worker] Mensajes atorados devueltos a la cola");
}

async function revisarComandosYLatido(accountId: string) {
  const [cuenta] = await db.select().from(schema.whatsappAccounts).where(eq(schema.whatsappAccounts.id, accountId)).limit(1);
  if (!cuenta) return null;

  await db
    .update(schema.whatsappAccounts)
    .set({ lastHeartbeatAt: new Date() })
    .where(eq(schema.whatsappAccounts.id, accountId));

  if (cuenta.command === "connect") {
    await actualizarCuenta(accountId, { command: null });
    if (cuenta.provider === "baileys" && !sock) {
      void iniciarBaileys(accountId);
    } else if (cuenta.provider !== "baileys") {
      await actualizarCuenta(accountId, { status: "connected", qrText: null });
    }
  } else if (cuenta.command === "disconnect") {
    desconectadoManualmente = true;
    await actualizarCuenta(accountId, { command: null, status: "disconnected", qrText: null });
    try {
      sock?.end(undefined);
    } catch {
      /* ya cerrado */
    }
    sock = null;
  } else if (cuenta.command === "reset_auth") {
    desconectadoManualmente = true;
    await actualizarCuenta(accountId, { command: null, status: "disconnected", qrText: null, connectedPhoneEncrypted: null, connectedPhoneHash: null });
    try {
      await sock?.logout();
    } catch {
      /* ignorar */
    }
    sock = null;
    await fs.rm(AUTH_DIR, { recursive: true, force: true }).catch(() => {});
    if (cuenta.provider === "baileys") {
      void iniciarBaileys(accountId);
    }
  }

  return cuenta;
}

async function main() {
  console.log(`[whatsapp-worker] Iniciando (${WORKER_ID}) · proveedor=${env.private.WHATSAPP_PROVIDER}`);
  const cuenta = await asegurarCuenta();
  await devolverAtoradosALaCola();

  if (cuenta.provider === "baileys") {
    if (await tieneSesionGuardada()) {
      console.log("[whatsapp-worker] Sesión previa encontrada; reconectando automáticamente…");
      void iniciarBaileys(cuenta.id);
    } else {
      await actualizarCuenta(cuenta.id, { status: "disconnected", qrText: null, lastHeartbeatAt: new Date() });
      console.log("[whatsapp-worker] Sin sesión vinculada todavía. Esperando clic en «Conectar WhatsApp» desde /whatsapp.");
    }
  } else if (cuenta.provider === "meta") {
    const metaLista = Boolean(env.private.WHATSAPP_META_ACCESS_TOKEN && env.private.WHATSAPP_META_PHONE_NUMBER_ID);
    await actualizarCuenta(cuenta.id, {
      status: metaLista ? "connected" : "disconnected",
      qrText: null,
      lastError: metaLista ? null : "Faltan WHATSAPP_META_ACCESS_TOKEN o WHATSAPP_META_PHONE_NUMBER_ID en .env.",
      lastHeartbeatAt: new Date()
    });
  } else {
    await actualizarCuenta(cuenta.id, { status: "connected", qrText: null, lastError: null, lastHeartbeatAt: new Date() });
  }

  let ultimoScheduler = 0;

  // Bucle principal: atiende comandos del panel, despacha cola y corre reglas cada 60 s
  for (;;) {
    try {
      const actual = await revisarComandosYLatido(cuenta.id);
      if (actual) {
        await despacharColaSaliente(actual.id, actual.provider, actual.dailyLimit);
      }
      if (Date.now() - ultimoScheduler >= 60_000) {
        ultimoScheduler = Date.now();
        await devolverAtoradosALaCola();
        await ejecutarReglasProgramadasEnWeb();
      }
    } catch (err) {
      console.error("[whatsapp-worker] Error en ciclo:", err instanceof Error ? err.message : err);
    }
    await sleep(2500);
  }
}

process.on("SIGINT", async () => {
  await closePgPool(pool);
  process.exit(0);
});
process.on("SIGTERM", async () => {
  await closePgPool(pool);
  process.exit(0);
});

void main();
