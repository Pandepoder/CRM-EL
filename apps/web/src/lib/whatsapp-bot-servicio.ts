import crypto from "node:crypto";
import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import { point } from "@turf/helpers";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";

import { createAuthenticatedActor, Permission, requirePermission, type ActorContext } from "@tonala/shared/auth";
import { esValorCifrado, huellaDeTelefono, schema } from "@tonala/shared/database";

import { aceptarSolicitud, rechazarSolicitud } from "@/lib/admision";
import { registrarCiudadano } from "@/lib/alta-ciudadano";
import { permissionChecker } from "@/lib/api-helpers";
import { hashPassword } from "@/lib/auth";
import { veCiudadano } from "@/lib/contact-visibility";
import { registrarUtilidadDeContacto } from "@/lib/utilidades-ciudadano-servicio";
import { getDatabaseClient } from "@/lib/db-client";
import { crearCuenta, rolesQuePuedeDar } from "@/lib/gobierno-de-cuentas";
import { buscarMunicipio, resolverMunicipio } from "@/lib/municipios-jalisco";
import { municipioDelUsuario } from "@/lib/municipio-usuario";
import { resolveUserNetworkScope, type UserNetworkScope } from "@/lib/network-hierarchy";
import { puedeEditarEquipo } from "@/lib/permisos-equipos";
import { permissionsForRole } from "@/lib/permissions";
import { generateUniquePersonalSlug } from "@/lib/personal-slug";
import { recordatoriosDe } from "@/lib/recordatorios";
import { ciudadanoConElTelefono } from "@/lib/telefono-repetido";
import {
  aclaroGuardarRepetido,
  esComandoBaja,
  extraerAccionSolicitud,
  extraerCodigoVinculacion,
  extraerRespuestaConfirmacion,
  extraerSlugRegistro,
  extraerSlugUnirme,
  nombreDeSolicitudValido,
  nombreParaSaludo,
  quitarDatosDeContacto,
  separarNombreYCorreo,
  telefonoNacional10,
  textoAyudaEquipo,
  textoBienvenidaCiudadano,
  variantesDeTelefono,
  type EntidadesExtraidas
} from "@/lib/whatsapp-dominio";
import { interpretarMensajeWhatsapp } from "@/lib/whatsapp-ia";
import {
  asegurarCuentaPrincipalWhatsapp,
  cancelarPendientesPorBaja,
  consumirCodigoVinculacion,
  crearEnlaceActivacionCuenta,
  darDeBajaElTelefono,
  encolarAlertaIncidenciaNueva,
  encolarAlertaSolicitudBrigada,
  encolarAvisoMensajeCiudadano,
  encolarMensajeWhatsapp,
  huellasDelTelefono,
  urlBaseDeLaApp,
  volverAAceptarMensajesDelTelefono
} from "@/lib/whatsapp-servicio";

const convs = schema.inboxConversations;
const msgs = schema.inboxMessages;
const sessions = schema.whatsappSessions;

export type MensajeEntranteWhatsapp = {
  fromPhone: string;
  text: string;
  providerMessageId?: string | undefined;
  messageType?: "text" | "audio" | "image" | "document" | "location" | "interactive" | undefined;
  mediaFileName?: string | undefined;
  mediaBase64?: string | undefined;
  mediaMimeType?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  accountId?: string | undefined;
  /** Cuando viene del simulador en `/whatsapp`, devuelve la respuesta sin encolar a un número externo. */
  modoSimulacion?: boolean | undefined;
  /** Quién opera el simulador (el maestro): cada mensaje de prueba queda en la auditoría a su nombre. */
  simuladoPor?: string | undefined;
};

/**
 * El simulador guarda de verdad lo que el bot hace, así que no puede usarse para hacerse pasar por otra
 * persona: solo con el WhatsApp vinculado de quien lo opera o con un número que no sea de ninguna cuenta
 * ni de ningún ciudadano del padrón. Devuelve el motivo del rechazo, o `null` si el número sirve.
 */
export async function motivoSiTelefonoDeSimulacionAjeno(telefono: string, operadorUserId: string): Promise<string | null> {
  const tel10 = telefonoNacional10(telefono);
  if (!tel10) return "Escribe un teléfono de 10 dígitos.";
  const huellas = variantesDeTelefono(tel10).map((v) => huellaDeTelefono(v)).filter((h): h is string => Boolean(h));
  const db = getDatabaseClient();
  const [cuenta] = await db
    .select({ id: schema.userProfiles.id })
    .from(schema.userProfiles)
    .where(
      and(
        sql`${schema.userProfiles.id} <> ${operadorUserId}`,
        or(inArray(schema.userProfiles.whatsappVerifiedPhoneHash, huellas), inArray(schema.userProfiles.phoneHash, huellas))
      )
    )
    .limit(1);
  if (cuenta) return "Ese número es de otra cuenta del sistema. Para probar usa tu propio WhatsApp vinculado o un número de prueba que no sea de nadie.";
  const [ciudadano] = await db
    .select({ id: schema.contacts.id })
    .from(schema.contacts)
    .where(inArray(schema.contacts.phoneHash, huellas))
    .limit(1);
  if (ciudadano) return "Ese número es de un ciudadano del padrón. Para probar usa un número de prueba que no sea de nadie.";
  return null;
}

export type ResultadoMensajeEntrante = {
  ok: true;
  duplicado: boolean;
  conversationId: string;
  respuesta: string | null;
  intencion: string | null;
  fuente: "reglas" | "gemini" | null;
};

async function resolverSeccionPorGps(lat: number, lng: number): Promise<{ sectionId: string; sectionNum: number; municipality: string | null } | null> {
  const db = getDatabaseClient();
  const pt = point([lng, lat]);
  const secciones = await db
    .select({
      id: schema.electoralSections.id,
      sectionNum: schema.electoralSections.sectionNum,
      municipality: schema.electoralSections.municipality,
      geomJson: schema.electoralSections.geomJson
    })
    .from(schema.electoralSections)
    .where(isNotNull(schema.electoralSections.geomJson));

  for (const s of secciones) {
    try {
      const g = s.geomJson as { type?: string } | null;
      if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
      if (booleanPointInPolygon(pt, g as never)) {
        return { sectionId: s.id, sectionNum: s.sectionNum, municipality: s.municipality };
      }
    } catch {
      /* geometría irregular se omite */
    }
  }
  return null;
}

async function guardarYEnviarRespuesta(entrada: {
  conversationId: string;
  telefono: string;
  respuesta: string;
  accountId: string;
  contactId: string | null;
  userProfileId: string | null;
  modoSimulacion?: boolean | undefined;
  ignorarOptOut?: boolean | undefined;
}) {
  const db = getDatabaseClient();
  const [msg] = await db
    .insert(msgs)
    .values({
      conversationId: entrada.conversationId,
      direction: "outbound",
      content: "[cifrado]",
      contentEncrypted: entrada.respuesta,
      messageType: "text",
      deliveryStatus: entrada.modoSimulacion ? "sent" : "queued"
    })
    .returning({ id: msgs.id });

  await db.update(convs).set({ lastMessageAt: new Date() }).where(eq(convs.id, entrada.conversationId));

  if (!entrada.modoSimulacion) {
    await encolarMensajeWhatsapp({
      telefono: entrada.telefono,
      mensaje: entrada.respuesta,
      idempotencyKey: `bot-reply:${msg!.id}`,
      priority: 2,
      accountId: entrada.accountId,
      conversationId: entrada.conversationId,
      contactId: entrada.contactId,
      userProfileId: entrada.userProfileId,
      ignorarOptOut: entrada.ignorarOptOut
    });
  }
}

async function guardarSesion(
  conversationId: string,
  actorUserId: string | null,
  flowType: "crear_ciudadano" | "registrar_incidencia" | "registrar_peticion" | "registrar_utilidad" | "auto_registro" | "unirme_brigada" | "crear_usuario",
  step: string,
  draft: Record<string, unknown>
) {
  const db = getDatabaseClient();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
  const clientRequestId = crypto.randomUUID();
  await db
    .insert(sessions)
    .values({
      conversationId,
      actorUserId,
      flowType,
      step,
      draftEncrypted: JSON.stringify(draft),
      clientRequestId,
      expiresAt,
      updatedAt: new Date()
    })
    .onConflictDoUpdate({
      target: sessions.conversationId,
      set: {
        actorUserId,
        flowType,
        step,
        draftEncrypted: JSON.stringify(draft),
        clientRequestId,
        expiresAt,
        updatedAt: new Date()
      }
    });
}

/** ¿Ese correo ya tiene una cuenta o una solicitud en revisión? (sin importar mayúsculas) */
async function correoYaUsado(correo: string): Promise<boolean> {
  const [fila] = await getDatabaseClient()
    .select({ id: schema.userProfiles.id })
    .from(schema.userProfiles)
    .where(sql`lower(${schema.userProfiles.email}) = ${correo.toLowerCase()}`)
    .limit(1);
  return Boolean(fila);
}

async function limpiarSesion(conversationId: string) {
  await getDatabaseClient().delete(sessions).where(eq(sessions.conversationId, conversationId));
}

function textoConfirmarIncidencia(e: EntidadesExtraidas, detalle: string, conFoto: boolean): string {
  return [
    "🚧 *Confirma la incidencia:*",
    `• Tipo: *${e.categoriaIncidencia || "incidencia"}*`,
    `• Detalle: ${detalle}`,
    e.municipio ? `• Municipio: ${e.municipio}${e.seccion ? ` (Sección ${e.seccion})` : ""}` : null,
    "• Ubicación: recibida ✅",
    conFoto ? "• Foto adjunta: sí ✅" : null,
    "",
    "Responde *SI* para registrar o *NO* para cancelar."
  ]
    .filter((x): x is string => Boolean(x))
    .join("\n");
}

function actorDesdeAlcance(alcance: UserNetworkScope): ActorContext {
  return createAuthenticatedActor({
    actorId: alcance.userId,
    roles: alcance.isMaster ? ["admin", "master_admin"] : [alcance.roleKey],
    permissions: permissionsForRole(alcance.roleKey),
    correlationId: crypto.randomUUID(),
    authenticationMethod: "password",
    requestStartedAt: new Date()
  });
}

// -----------------------------------------------------------------------------
// Ejecución de borradores confirmados (cuando el usuario responde SI)
// -----------------------------------------------------------------------------

async function ejecutarBorradorConfirmado(
  sesion: {
    id: string;
    flowType: string;
    clientRequestId: string;
    draftEncrypted: string;
  },
  actor: ActorContext | null,
  alcance: UserNetworkScope | null,
  remitenteTel: string,
  contactoIdActual: string | null
): Promise<string> {
  let draft: Record<string, unknown> = {};
  try {
    draft = JSON.parse(sesion.draftEncrypted) as Record<string, unknown>;
  } catch {
    return "No pude recuperar el borrador anterior. Escríbeme los datos de nuevo.";
  }

  const db = getDatabaseClient();

  if (sesion.flowType === "crear_ciudadano" && actor && alcance) {
    const e = (draft.entidades ?? {}) as EntidadesExtraidas;
    const lat = typeof draft.latitude === "number" ? draft.latitude : undefined;
    const lng = typeof draft.longitude === "number" ? draft.longitude : undefined;
    const foto = typeof draft.mediaFileName === "string" ? `/api/uploads/${draft.mediaFileName}` : undefined;
    const municipioFinal = e.municipio || (await municipioDelUsuario(actor.actorId)) || undefined;

    // Si es brigadista sin permiso ContactsCreate, entra como prospecto (respeta permisos del CRM).
    if (!requirePermission(actor, Permission.ContactsCreate, permissionChecker).ok) {
      const nombre = [e.nombre, e.apellidoPaterno, e.apellidoMaterno].filter(Boolean).join(" ") || "Vecino registrado por WhatsApp";
      const muniId = alcance.userMunicipalityId;
      await db
        .insert(schema.rapidActivityProspects)
        .values({
          prospectName: nombre,
          // Estas columnas no van cifradas: solo colonia y municipio, nunca teléfono ni calle.
          locationText: [e.colonia, municipioFinal].filter(Boolean).join(", ") || null,
          commitments: e.articuloApoyo ? `Solicita apoyo: ${e.articuloApoyo}` : null,
          dispositionNotes: e.descripcion ? quitarDatosDeContacto(e.descripcion, e) : null,
          createdByUserId: actor.actorId,
          ...(muniId ? { municipalityId: muniId } : {}),
          clientRequestId: sesion.clientRequestId
        })
        .onConflictDoNothing();
      return `✅ Guardé a *${nombre}* como *prospecto* en tu Agenda (tu perfil brigadista registra prospectos listos para convertir).\nSu teléfono y domicilio no se guardan en el prospecto: tu líder los anota al registrarlo como ciudadano.\nVer en: ${urlBaseDeLaApp()}/equipo`;
    }

    const r = await registrarCiudadano(actor, {
      firstName: e.nombre,
      lastName: e.apellidoPaterno,
      maternalLastName: e.apellidoMaterno,
      phone: e.telefono,
      email: e.correo,
      birthDay: e.diaNacimiento,
      birthMonth: e.mesNacimiento,
      birthYear: e.anioNacimiento,
      address: e.domicilio,
      colony: e.colonia,
      municipality: municipioFinal,
      sectionNum: e.seccion,
      exactLatitude: lat,
      exactLongitude: lng,
      bardaPhotoUrl: foto,
      origin: "whatsapp",
      initialNote: e.descripcion,
      clientRequestId: sesion.clientRequestId,
      confirmarTelefonoRepetido: Boolean(draft.confirmarRepetido)
    });

    if (!r.ok) {
      if (r.code === "telefono_repetido") {
        return `⚠️ ${r.message}\nSi confirmas que es otra persona, vuelve a mandarme el mensaje aclarando "guardar aunque se repita".`;
      }
      return `No pude guardar al ciudadano: ${r.message}`;
    }

    // Marcar auditoría específica de bot + opt-in si es alta por WhatsApp
    await db.insert(schema.auditLogs).values({
      actorUserId: actor.actorId,
      action: "whatsapp.bot_contact_create",
      entityType: "contact",
      entityId: r.contactId,
      afterData: { repetido: r.repetido },
      correlationId: actor.correlationId
    });

    const extras: string[] = [];
    if (e.articuloApoyo) {
      // Por el servicio de utilidades: mismo permiso, validaciones y auditoría que la ficha.
      const u = await registrarUtilidadDeContacto(actor, r.contactId, {
        itemName: e.articuloApoyo,
        quantity: e.cantidadApoyo ?? 1,
        folio: e.folioApoyo ?? null,
        deliveryStatus: "pendiente",
        clientRequestId: sesion.clientRequestId
      });
      if (u.ok) extras.push(`apoyo *${e.articuloApoyo}*`);
    }

    const extraTxt = extras.length > 0 ? ` y su ${extras.join(" y ")}` : "";
    return `✅ ¡Listo! Registré al ciudadano${extraTxt}.\nFicha: ${urlBaseDeLaApp()}/crm/contacts/${r.contactId}`;
  }

  if (sesion.flowType === "registrar_incidencia" && actor && alcance) {
    const e = (draft.entidades ?? {}) as EntidadesExtraidas;
    // Sin ubicación no se inventa una: antes caía en el centro de Tonalá. El paso «pedir_ubicacion» la pide
    // antes de confirmar; esto es solo la red de seguridad.
    if (typeof draft.latitude !== "number" || typeof draft.longitude !== "number") {
      return "Me faltó la *ubicación* de la incidencia. Mándame tu ubicación (📎 → Ubicación) junto con el reporte y lo registro.";
    }
    const lat = draft.latitude;
    const lng = draft.longitude;
    const foto = typeof draft.mediaFileName === "string" ? [`/api/uploads/${draft.mediaFileName}`] : null;
    const coordina = alcance.isAdmin || alcance.isLeader;
    const estadoInicial = coordina ? "active" : "pendiente";
    const categoria = e.categoriaIncidencia || "incidencia";
    // La sección manda sobre el municipio escrito, como en POST /api/map/reports: un municipio distinto al
    // de su sección la dejaba contada en otro municipio, a la vista de otra administración.
    let sectionId: string | null = typeof draft.sectionId === "string" ? draft.sectionId : null;
    let municipioDeLaSeccion: string | null = null;
    if (sectionId) {
      const [s] = await db
        .select({ municipality: schema.electoralSections.municipality })
        .from(schema.electoralSections)
        .where(eq(schema.electoralSections.id, sectionId))
        .limit(1);
      if (s) municipioDeLaSeccion = s.municipality;
      else sectionId = null;
    }
    if (!sectionId && e.seccion) {
      const [s] = await db
        .select({ id: schema.electoralSections.id, municipality: schema.electoralSections.municipality })
        .from(schema.electoralSections)
        .where(eq(schema.electoralSections.sectionNum, e.seccion))
        .limit(1);
      sectionId = s?.id ?? null;
      municipioDeLaSeccion = s?.municipality ?? null;
    }
    const municipioNombre = municipioDeLaSeccion ?? resolverMunicipio(e.municipio) ?? null;
    // Sin municipio conocido no se manda la llave: el disparador de la 0022 pone la de quien la levanta.
    const muniId = municipioNombre
      ? (await db.select({ id: schema.municipalities.id }).from(schema.municipalities).where(eq(schema.municipalities.name, municipioNombre)).limit(1))[0]?.id
      : undefined;

    const titulo = quitarDatosDeContacto(e.titulo || e.descripcion || `Incidencia (${categoria})`, e).slice(0, 150);
    const descripcion = e.descripcion ? quitarDatosDeContacto(e.descripcion, e) : titulo;

    const [creada] = await db
      .insert(schema.eventReports)
      .values({
        title: titulo,
        description: descripcion,
        latitude: lat,
        longitude: lng,
        category: categoria,
        municipality: municipioNombre,
        ...(muniId ? { municipalityId: muniId } : {}),
        sectionId,
        status: estadoInicial,
        mediaUrls: foto,
        locationText: [e.domicilio, e.colonia, municipioNombre].filter(Boolean).join(", ") || null,
        createdByUserId: actor.actorId,
        clientRequestId: sesion.clientRequestId
      })
      .onConflictDoNothing()
      .returning({ id: schema.eventReports.id, municipalityId: schema.eventReports.municipalityId });

    if (creada) {
      await encolarAlertaIncidenciaNueva({
        reportId: creada.id,
        titulo,
        categoria,
        status: estadoInicial,
        municipalityId: creada.municipalityId,
        autorUserId: actor.actorId
      }).catch(() => {});
    }

    return coordina
      ? `✅ Incidencia registrada en el mapa (${categoria}).\nVer: ${urlBaseDeLaApp()}/mapa${creada ? `?incidencia=${creada.id}` : ""}`
      : `✅ Aviso enviado como *por aceptar* a tu coordinación (${categoria}). Puedes verlo en ${urlBaseDeLaApp()}/avisar-incidencia`;
  }

  if (sesion.flowType === "registrar_peticion" && actor && alcance) {
    const e = (draft.entidades ?? {}) as EntidadesExtraidas;
    // La llave de municipio es la de quien la anota (la pone el disparador de la 0022), como en la
    // pantalla: tomarla del municipio que menciona el mensaje la dejaba a la vista de otra administración.
    const municipioNombre = resolverMunicipio(e.municipio) ?? null;

    let contactId: string | null = null;
    if (e.telefono) {
      const encontrado = await ciudadanoConElTelefono(e.telefono);
      if (encontrado && (await veCiudadano(alcance, encontrado))) contactId = encontrado;
    }

    // El texto de una petición no va cifrado y se ve en la lista aunque no se vea al vecino: sin teléfono,
    // correo ni domicilio (el vecino queda ligado por contactId).
    const titulo = quitarDatosDeContacto(e.titulo || e.descripcion || "Petición registrada por WhatsApp", e).slice(0, 150);
    const descripcionPeticion = e.descripcion ? quitarDatosDeContacto(e.descripcion, e) : titulo;
    const foto = typeof draft.mediaFileName === "string" ? [`/api/uploads/${draft.mediaFileName}`] : null;
    const [creada] = await db
      .insert(schema.socialListening)
      .values({
        contactId,
        categories: [e.categoriaEscucha || "problematica"],
        title: titulo,
        description: descripcionPeticion,
        photoUrls: foto,
        latitude: typeof draft.latitude === "number" ? draft.latitude : null,
        longitude: typeof draft.longitude === "number" ? draft.longitude : null,
        locationText: [e.colonia, municipioNombre].filter(Boolean).join(", ") || null,
        status: "pendiente",
        createdByUserId: actor.actorId,
        clientRequestId: sesion.clientRequestId
      })
      .onConflictDoNothing()
      .returning({ id: schema.socialListening.id });

    return `✅ Petición anotada en *Escucha Social*.\nVer en: ${urlBaseDeLaApp()}/escucha-social${creada ? `?peticion=${creada.id}` : ""}`;
  }

  if (sesion.flowType === "registrar_utilidad" && actor && alcance) {
    const e = (draft.entidades ?? {}) as EntidadesExtraidas;
    if (!requirePermission(actor, Permission.ContactsCreate, permissionChecker).ok) {
      return "Solo consulta: tu rol no registra utilidades o apoyos. Si hace falta, avisa a quien lidera tu brigada.";
    }
    if (!e.articuloApoyo) return "Falta indicar qué apoyo o utilidad registrar (por ejemplo: Tinaco, Calentador, Despensa).";
    const encontrado = e.telefono ? await ciudadanoConElTelefono(e.telefono) : null;
    if (!encontrado || !(await veCiudadano(alcance, encontrado))) {
      return "No encontré un ciudadano visible con ese teléfono para ligarle el apoyo. Regístralo primero con `/alta`.";
    }
    const u = await registrarUtilidadDeContacto(actor, encontrado, {
      itemName: e.articuloApoyo,
      quantity: e.cantidadApoyo ?? 1,
      folio: e.folioApoyo ?? null,
      deliveryStatus: "pendiente",
      clientRequestId: sesion.clientRequestId
    });
    if (!u.ok) return u.status === 403 ? `Solo consulta: ${u.message}` : `No pude registrar el apoyo: ${u.message}`;
    return `✅ Registré *${e.articuloApoyo}* en la ficha del ciudadano.\nVer: ${urlBaseDeLaApp()}/crm/contacts/${encontrado}`;
  }

  if (sesion.flowType === "crear_usuario" && actor && alcance) {
    if (!alcance.isAdmin) return "Solo administración puede crear cuentas del sistema.";
    const e = (draft.entidades ?? {}) as EntidadesExtraidas;
    const rolesDisponibles = await rolesQuePuedeDar(alcance);
    const rolElegido = rolesDisponibles.find((r) => r.key === (e.rolUsuario || "visit_responsible")) ?? rolesDisponibles.find((r) => r.key === "visit_responsible");
    if (!rolElegido) return "No tienes permisos para asignar ese rol.";
    const nombre = [e.nombre, e.apellidoPaterno, e.apellidoMaterno].filter(Boolean).join(" ").trim();
    if (!nombre || !e.correo) return "Necesito nombre y correo para crear la cuenta.";

    // Contraseña inicial aleatoria imposible de adivinar: la persona fijará la suya en `/activar-cuenta`.
    const passTemporal = crypto.randomBytes(24).toString("base64url");
    const muniNombre = e.municipio || (await municipioDelUsuario(actor.actorId)) || null;
    const res = await crearCuenta(actor, alcance, {
      displayName: nombre,
      email: e.correo,
      password: passTemporal,
      roleId: rolElegido.id,
      municipio: muniNombre,
      telefono: e.telefono ?? null
    });
    if (!res.ok) return `No se pudo crear la cuenta: ${res.error}`;

    const [creado] = await db
      .select({ id: schema.userProfiles.id })
      .from(schema.userProfiles)
      .where(sql`lower(${schema.userProfiles.email}) = ${e.correo.toLowerCase()}`)
      .limit(1);

    const enlace = creado ? await crearEnlaceActivacionCuenta(creado.id, actor.actorId) : `${urlBaseDeLaApp()}/login`;
    if (e.telefono && creado) {
      await encolarMensajeWhatsapp({
        telefono: e.telefono,
        mensaje: `¡Bienvenido a *Jalisco OS*, ${nombre}! 🎉\nTu cuenta (${e.correo}) ya está lista.\nAbre este enlace seguro (válido 24 h) para elegir tu contraseña y entrar:\n${enlace}`,
        idempotencyKey: `activacion:${creado.id}`,
        priority: 2,
        userProfileId: creado.id
      });
    }

    return [
      `✅ Cuenta creada para *${nombre}* (${rolElegido.name}).`,
      e.telefono
        ? "Le envié su enlace seguro de activación por WhatsApp para que elija su contraseña."
        : `Comparte este enlace seguro (válido 24 h) para que elija su contraseña:\n${enlace}`
    ].join("\n");
  }

  if (sesion.flowType === "auto_registro") {
    // Auto-registro ciudadano sin oráculo: si el teléfono ya existe, se agradece igual sin revelar que estaba en el padrón.
    const existente = contactoIdActual ?? (await ciudadanoConElTelefono(remitenteTel));
    if (existente) {
      // Igual que la baja, vale para todas las fichas de ese teléfono (la familia que comparte celular).
      await volverAAceptarMensajesDelTelefono({ huellasTelefono: huellasDelTelefono(remitenteTel), contactId: existente });
      return "✅ ¡Gracias por registrarte en *Jalisco OS*! Ya quedaste anotado para recibir avisos y mensajes. (Responde *BAJA* cuando gustes.)";
    }

    const hostUserId = typeof draft.hostUserId === "string" ? draft.hostUserId : null;
    const [dueno] = hostUserId
      ? await db.select({ id: schema.userProfiles.id, municipalityId: schema.userProfiles.municipalityId }).from(schema.userProfiles).where(eq(schema.userProfiles.id, hostUserId)).limit(1)
      : await db.select({ id: schema.userProfiles.id, municipalityId: schema.userProfiles.municipalityId }).from(schema.userProfiles).where(eq(schema.userProfiles.isMasterAdmin, true)).limit(1);

    if (!dueno) return "✅ ¡Gracias! Recibimos tus datos y pronto alguien del equipo se pondrá en contacto contigo.";

    const nombre = (typeof draft.nombre === "string" && draft.nombre.trim() ? draft.nombre.trim() : "Vecino").slice(0, 120);
    const municipioNombre = typeof draft.municipio === "string" ? buscarMunicipio(draft.municipio)?.name ?? null : null;
    const muniRow = municipioNombre
      ? (await db.select({ id: schema.municipalities.id }).from(schema.municipalities).where(eq(schema.municipalities.name, municipioNombre)).limit(1))[0]
      : null;

    const tel10 = telefonoNacional10(remitenteTel);
    const huella = tel10 ? huellaDeTelefono(tel10) : null;
    const contactId = crypto.randomUUID();

    await db
      .insert(schema.contacts)
      .values({
        id: contactId,
        displayName: nombre,
        // «Ma. Guadalupe Torres» → «Ma. Guadalupe», no «Ma.»; «Lic. Ana López» → «Ana».
        firstName: nombreParaSaludo(nombre) || nombre,
        phone: tel10,
        phoneHash: huella,
        colony: typeof draft.colonia === "string" ? draft.colonia : "Por identificar",
        municipality: municipioNombre,
        municipalityId: muniRow?.id ?? dueno.municipalityId,
        origin: "whatsapp",
        preferredContactMethod: "whatsapp",
        createdByUserId: dueno.id,
        referredByUserId: dueno.id,
        actualContactUserId: dueno.id,
        createdAt: new Date(),
        firstContactDate: new Date(),
        whatsappOptIn: true,
        whatsappOptInAt: new Date(),
        whatsappOptInSource: "whatsapp",
        whatsappLastInboundAt: new Date(),
        clientRequestId: sesion.clientRequestId
      })
      .onConflictDoNothing();

    if (huella) {
      await db
        .update(convs)
        .set({ contactId, municipalityId: muniRow?.id ?? dueno.municipalityId })
        .where(eq(convs.phoneHash, huella));
    }

    return "✅ ¡Gracias por registrarte en *Jalisco OS*! Ya quedaste anotado para recibir avisos y mensajes. (Responde *BAJA* cuando gustes.)";
  }

  return "No pude completar esa acción. Escribe `/ayuda` para ver las opciones.";
}

// -----------------------------------------------------------------------------
// Punto de entrada principal para todo mensaje entrante (Baileys, Meta o Simulador)
// -----------------------------------------------------------------------------

export async function procesarMensajeEntranteWhatsapp(entrada: MensajeEntranteWhatsapp): Promise<ResultadoMensajeEntrante> {
  const db = getDatabaseClient();
  const tel10 = telefonoNacional10(entrada.fromPhone);
  const huellaPrincipal = tel10 ? huellaDeTelefono(tel10) : null;
  if (!tel10 || !huellaPrincipal) {
    throw new Error("Teléfono remitente inválido para WhatsApp.");
  }

  // 1. Idempotencia estricta por providerMessageId
  if (entrada.providerMessageId) {
    const [previo] = await db
      .select({ conversationId: msgs.conversationId })
      .from(msgs)
      .where(eq(msgs.providerMessageId, entrada.providerMessageId))
      .limit(1);
    if (previo) {
      return { ok: true, duplicado: true, conversationId: previo.conversationId, respuesta: null, intencion: null, fuente: null };
    }
  }

  const cuenta = entrada.accountId ? { id: entrada.accountId } : await asegurarCuentaPrincipalWhatsapp();
  const huellasVariantes = variantesDeTelefono(tel10).map((v) => huellaDeTelefono(v)).filter((h): h is string => Boolean(h));

  // 2. Identificar remitente: primero equipo verificado, luego ciudadano por phone_hash
  const [usuarioEquipo] = await db
    .select({
      id: schema.userProfiles.id,
      displayName: schema.userProfiles.displayName,
      municipalityId: schema.userProfiles.municipalityId,
      roleKey: schema.roles.key
    })
    .from(schema.userProfiles)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.userProfiles.roleId))
    .where(
      and(
        eq(schema.userProfiles.status, "active"),
        inArray(schema.userProfiles.whatsappVerifiedPhoneHash, huellasVariantes)
      )
    )
    .limit(1);

  const [ciudadano] = usuarioEquipo
    ? [undefined]
    : await db
        .select({
          id: schema.contacts.id,
          displayName: schema.contacts.displayName,
          municipalityId: schema.contacts.municipalityId
        })
        .from(schema.contacts)
        .where(and(eq(schema.contacts.status, "active"), inArray(schema.contacts.phoneHash, huellasVariantes)))
        .limit(1);

  // 3. Buscar o crear conversación cifrada
  const externalId = `wa:${huellaPrincipal}`;
  let [conv] = await db
    .select()
    .from(convs)
    .where(and(eq(convs.channel, "whatsapp"), or(eq(convs.externalId, externalId), inArray(convs.phoneHash, huellasVariantes))))
    .limit(1);

  if (!conv) {
    const [nueva] = await db
      .insert(convs)
      .values({
        channel: "whatsapp",
        externalId,
        accountId: cuenta.id,
        contactId: ciudadano?.id ?? null,
        userProfileId: usuarioEquipo?.id ?? null,
        municipalityId: usuarioEquipo?.municipalityId ?? ciudadano?.municipalityId ?? null,
        phoneEncrypted: tel10,
        phoneHash: huellaPrincipal,
        status: "open",
        unreadCount: 1,
        lastMessageAt: new Date()
      })
      .returning();
    conv = nueva!;
  } else {
    await db
      .update(convs)
      .set({
        lastMessageAt: new Date(),
        unreadCount: sql`${convs.unreadCount} + 1`,
        ...(usuarioEquipo && !conv.userProfileId ? { userProfileId: usuarioEquipo.id } : {}),
        ...(ciudadano && !conv.contactId ? { contactId: ciudadano.id } : {}),
        ...(!conv.municipalityId && (usuarioEquipo?.municipalityId || ciudadano?.municipalityId)
          ? { municipalityId: usuarioEquipo?.municipalityId ?? ciudadano?.municipalityId }
          : {})
      })
      .where(eq(convs.id, conv.id));
  }

  // Si es ciudadano, anotamos última interacción entrante (ventana 24 h + opt-in implícito si no dio baja)
  if (ciudadano) {
    await db
      .update(schema.contacts)
      .set({ whatsappLastInboundAt: new Date() })
      .where(eq(schema.contacts.id, ciudadano.id));
  }

  const textoOriginal = (entrada.text || "").trim();
  const [mensajeGuardado] = await db
    .insert(msgs)
    .values({
      conversationId: conv.id,
      direction: "inbound",
      content: "[cifrado]",
      contentEncrypted: textoOriginal || (entrada.messageType === "audio" ? "[Nota de voz]" : entrada.messageType === "image" ? "[Imagen]" : "[Ubicación]"),
      providerMessageId: entrada.providerMessageId ?? null,
      messageType: entrada.messageType ?? "text",
      mediaFileName: entrada.mediaFileName ?? null,
      deliveryStatus: "delivered"
    })
    .returning({ id: msgs.id });

  if (entrada.modoSimulacion && entrada.simuladoPor) {
    await db.insert(schema.auditLogs).values({
      actorUserId: entrada.simuladoPor,
      action: "whatsapp.simulation",
      entityType: "inbox_conversation",
      entityId: conv.id,
      afterData: { telefono: `•••• ${tel10.slice(-4)}` },
      correlationId: crypto.randomUUID()
    });
  }

  const responder = async (respuesta: string, intencion: string | null, fuente: "reglas" | "gemini" | null = "reglas", ignorarOptOut = false): Promise<ResultadoMensajeEntrante> => {
    await guardarYEnviarRespuesta({
      conversationId: conv.id,
      telefono: tel10,
      respuesta,
      accountId: cuenta.id,
      contactId: ciudadano?.id ?? conv.contactId,
      userProfileId: usuarioEquipo?.id ?? conv.userProfileId,
      modoSimulacion: entrada.modoSimulacion,
      ignorarOptOut
    });
    return { ok: true, duplicado: false, conversationId: conv.id, respuesta, intencion, fuente };
  };

  // 4. Comandos críticos de Nivel 1 (siempre se atienden incluso si la IA está pausada)

  // 4a. Baja inmediata (BAJA / STOP / CANCELAR / «no más mensajes»). También cuando la IA entiende que
  // la persona pide la baja con otras palabras (más abajo). Se cancela además lo que ya estaba en la
  // cola: quien pidió que no, no recibe ni la campaña que salía en una hora.
  const darDeBaja = async (fuente: "reglas" | "gemini") => {
    await limpiarSesion(conv.id);
    // La baja es del teléfono: quedan de baja todas sus fichas (la familia que comparte celular), cada
    // una con su renglón en la auditoría. Antes solo la primera que se encontraba, y la siguiente campaña
    // le volvía a escribir por las demás.
    await darDeBajaElTelefono({ huellasTelefono: huellasVariantes, contactId: ciudadano?.id ?? null });
    await cancelarPendientesPorBaja({ contactId: ciudadano?.id ?? null, huellasTelefono: huellasVariantes });
    return responder("Listo ✅. Ya no recibirás avisos ni mensajes automáticos de Jalisco OS.", "baja", fuente, true);
  };
  if (textoOriginal && esComandoBaja(textoOriginal)) {
    // «Cancelar» con un borrador abierto (un alta o un reporte por confirmar) cancela el borrador, no
    // da de baja a la persona.
    if (/^cancelar[.!]*$/i.test(textoOriginal.trim())) {
      const [abierta] = await db
        .select({ expiresAt: sessions.expiresAt })
        .from(sessions)
        .where(eq(sessions.conversationId, conv.id))
        .limit(1);
      if (abierta && abierta.expiresAt.getTime() >= Date.now()) {
        await limpiarSesion(conv.id);
        return responder("Cancelado 👍. No se guardó nada. (Si lo que quieres es dejar de recibir mensajes, escribe *BAJA*.)", "otro");
      }
    }
    return darDeBaja("reglas");
  }

  // 4b. Vinculación de cuenta de equipo (`VINCULAR 123456`)
  const codigoVinc = textoOriginal ? extraerCodigoVinculacion(textoOriginal) : null;
  if (codigoVinc) {
    if (entrada.simuladoPor) return responder("En el simulador no se vinculan cuentas: manda VINCULAR desde tu propio WhatsApp.", "ayuda");
    const res = await consumirCodigoVinculacion(codigoVinc, tel10);
    if (!res.ok) return responder(`❌ ${res.motivo}`, "ayuda");
    await db.update(convs).set({ userProfileId: res.userId }).where(eq(convs.id, conv.id));
    return responder(
      `✅ ¡Listo, *${res.displayName}*! Tu WhatsApp quedó vinculado a tu cuenta de Jalisco OS.\n\n${textoAyudaEquipo(res.roleKey === "admin")}`,
      "ayuda"
    );
  }

  // 4c. Si un humano pausó la IA en esta conversación, guardamos el mensaje sin interrumpir
  const iaPausada = conv.aiPaused && (!conv.aiPausedUntil || conv.aiPausedUntil.getTime() > Date.now());
  if (iaPausada && !usuarioEquipo) {
    return { ok: true, duplicado: false, conversationId: conv.id, respuesta: null, intencion: null, fuente: null };
  }

  const alcance = usuarioEquipo ? await resolveUserNetworkScope(usuarioEquipo.id) : null;
  const actor = alcance ? actorDesdeAlcance(alcance) : null;

  // 4d. Aprobar o rechazar solicitud de brigada desde WhatsApp (`APROBAR abc12345`)
  if (usuarioEquipo && alcance && actor && textoOriginal) {
    const accionSol = extraerAccionSolicitud(textoOriginal);
    if (accionSol) {
      const candidatas = await db
        .select({
          id: schema.userProfiles.id,
          displayName: schema.userProfiles.displayName,
          phone: schema.userProfiles.phone,
          municipalityId: schema.userProfiles.municipalityId,
          roleKey: schema.roles.key
        })
        .from(schema.userProfiles)
        .innerJoin(schema.roles, eq(schema.roles.id, schema.userProfiles.roleId))
        .where(eq(schema.userProfiles.status, "pending"));

      const objetivo = candidatas.find((c) => c.id.toLowerCase().startsWith(accionSol.prefijoId));
      const equiposDelObjetivo = objetivo
        ? await db
            .select({ id: schema.teams.id, leaderId: schema.teams.leaderId })
            .from(schema.teamMembers)
            .innerJoin(schema.teams, eq(schema.teams.id, schema.teamMembers.teamId))
            .where(eq(schema.teamMembers.userId, objetivo.id))
        : [];
      // La misma regla que la web (admin-equipos/actions.ts): el maestro; la administración, sobre la
      // gente de su municipio o de un equipo que gobierna; el líder, sobre su propio equipo. Quien solo
      // compartió su QR (brigadista o capturista) no decide. Una cuenta de administración pendiente,
      // solo el maestro. Lo que no se puede decidir responde igual que lo que no existe.
      const puedeDecidir =
        objetivo !== undefined &&
        (alcance.isMaster ||
          (objetivo.roleKey !== "admin" &&
            ((alcance.isAdmin &&
              ((alcance.adminMunicipalityId !== null && alcance.adminMunicipalityId === objetivo.municipalityId) ||
                equiposDelObjetivo.some((t) => puedeEditarEquipo(alcance, t.id)))) ||
              equiposDelObjetivo.some((t) => t.leaderId === alcance.userId))));
      if (!objetivo || !puedeDecidir) return responder("No encontré una solicitud pendiente con ese código bajo tu mando.", "otro");

      if (accionSol.accion === "aprobar") {
        const ok = await aceptarSolicitud(objetivo.id, actor);
        if (!ok) return responder("Esa solicitud ya fue resuelta por alguien más.", "otro");
        await db.insert(schema.auditLogs).values({
          actorUserId: actor.actorId,
          action: "whatsapp.bot_user_approve",
          entityType: "user_profile",
          entityId: objetivo.id,
          afterData: { aprobada: true },
          correlationId: actor.correlationId
        });
        const enlace = await crearEnlaceActivacionCuenta(objetivo.id, actor.actorId);
        if (objetivo.phone && !esValorCifrado(objetivo.phone)) {
          await encolarMensajeWhatsapp({
            telefono: objetivo.phone,
            mensaje: `✅ ¡Tu solicitud fue aprobada, *${objetivo.displayName}*! Abre este enlace seguro (válido 24 h) para elegir tu contraseña y entrar a Jalisco OS:\n${enlace}`,
            idempotencyKey: `aprobacion-wa:${objetivo.id}`,
            priority: 2,
            userProfileId: objetivo.id
          });
        }
        return responder(`✅ Aprobaste a *${objetivo.displayName}*. Ya le enviamos su enlace seguro para activar su contraseña.`, "invitar_brigadista");
      } else {
        const ok = await rechazarSolicitud(objetivo.id, actor);
        return responder(ok ? `Listo, rechazaste la solicitud de *${objetivo.displayName}*.` : "Esa solicitud ya fue resuelta.", "invitar_brigadista");
      }
    }
  }

  // 4e. Enlace de invitación a brigada (`UNIRME-<slug>`)
  const slugUnirme = textoOriginal ? extraerSlugUnirme(textoOriginal) : null;
  if (slugUnirme) {
    const [anfitrion] = await db
      .select({ id: schema.userProfiles.id, displayName: schema.userProfiles.displayName })
      .from(schema.userProfiles)
      .where(and(eq(schema.userProfiles.personalSlug, slugUnirme), eq(schema.userProfiles.status, "active")))
      .limit(1);
    if (!anfitrion) return responder("Ese enlace de invitación ya no es válido.", "otro");

    await guardarSesion(conv.id, null, "unirme_brigada", "pedir_datos", {
      hostUserId: anfitrion.id,
      hostName: anfitrion.displayName
    });
    return responder(
      `¡Hola! Te invitó *${anfitrion.displayName}* a sumarte a su equipo en Jalisco OS.\n\nPor favor respóndeme en un solo mensaje tu *nombre completo y tu correo electrónico* (ejemplo: *Carlos Ruiz López, carlos@correo.com*).`,
      "invitar_brigadista"
    );
  }

  // 4f. Enlace de auto-registro ciudadano (`REGISTRO-<slug>`)
  const slugReg = textoOriginal ? extraerSlugRegistro(textoOriginal) : null;
  if (slugReg) {
    const [anfitrion] = await db
      .select({ id: schema.userProfiles.id, displayName: schema.userProfiles.displayName })
      .from(schema.userProfiles)
      .where(and(eq(schema.userProfiles.personalSlug, slugReg), eq(schema.userProfiles.status, "active")))
      .limit(1);
    await guardarSesion(conv.id, null, "auto_registro", "pedir_datos", {
      hostUserId: anfitrion?.id ?? null
    });
    return responder(
      "¡Qué gusto saludarte! 🙌 Para registrarte, respóndeme en un mensaje tu *nombre completo, tu colonia y municipio* (ejemplo: *Ana López, col. Centro, Tonalá*). Al responder aceptas recibir avisos por WhatsApp (puedes darte de baja en cualquier momento escribiendo BAJA).",
      "auto_registro"
    );
  }

  // 5. Sesión activa pendiente de confirmación (`SI`/`NO`) o paso guiado
  const [sesionActiva] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.conversationId, conv.id))
    .limit(1);

  if (sesionActiva) {
    if (sesionActiva.expiresAt.getTime() < Date.now()) {
      await limpiarSesion(conv.id);
    } else if (sesionActiva.flowType === "registrar_incidencia" && sesionActiva.step === "pedir_ubicacion") {
      if (extraerRespuestaConfirmacion(textoOriginal) === "no") {
        await limpiarSesion(conv.id);
        return responder("Cancelado 👍. No se guardó nada.", "registrar_incidencia");
      }
      if (typeof entrada.latitude !== "number" || typeof entrada.longitude !== "number") {
        return responder("Sigo esperando la *ubicación* de la incidencia (📎 → Ubicación). Escribe *NO* para cancelar.", "registrar_incidencia");
      }
      const borrador = JSON.parse(sesionActiva.draftEncrypted) as { entidades?: EntidadesExtraidas; mediaFileName?: string };
      const seccion = await resolverSeccionPorGps(entrada.latitude, entrada.longitude);
      const ent: EntidadesExtraidas = { ...(borrador.entidades ?? {}), ...(seccion ? { seccion: seccion.sectionNum, municipio: seccion.municipality ?? undefined } : {}) };
      await guardarSesion(conv.id, sesionActiva.actorUserId, "registrar_incidencia", "confirmar", {
        ...borrador,
        entidades: ent,
        latitude: entrada.latitude,
        longitude: entrada.longitude,
        sectionId: seccion?.sectionId ?? null
      });
      return responder(textoConfirmarIncidencia(ent, ent.descripcion ?? "", Boolean(borrador.mediaFileName)), "registrar_incidencia");
    } else if (sesionActiva.step === "confirmar") {
      const conf = extraerRespuestaConfirmacion(textoOriginal);
      if (conf === "si") {
        const resTxt = await ejecutarBorradorConfirmado(sesionActiva, actor, alcance, tel10, ciudadano?.id ?? null);
        await limpiarSesion(conv.id);
        return responder(resTxt, sesionActiva.flowType);
      }
      if (conf === "no") {
        await limpiarSesion(conv.id);
        return responder("Cancelado 👍. No se guardó nada. Cuando quieras puedes enviarme otro mensaje.", sesionActiva.flowType);
      }
    } else if (sesionActiva.flowType === "unirme_brigada" && sesionActiva.step === "pedir_datos") {
      if (extraerRespuestaConfirmacion(textoOriginal) === "no") {
        await limpiarSesion(conv.id);
        return responder("Cancelado 👍. No se envió ninguna solicitud.", "invitar_brigadista");
      }
      const draft = JSON.parse(sesionActiva.draftEncrypted) as { hostUserId: string; hostName: string; correo?: string };
      // El correo se quita tal como vino (con mayúsculas o no) y también «Mi nombre es…», «y mi correo
      // es…», «gracias», el celular y los emojis: antes la cuenta quedaba con eso dentro del nombre. Si lo
      // que queda no es un nombre con apellido, se vuelve a pedir. Quien corrige su nombre (dijo NO a la
      // confirmación) ya dio su correo: se conserva.
      const separado = separarNombreYCorreo(textoOriginal);
      const correo = separado.correo || draft.correo || "";
      const nombre = separado.nombre;
      if (!correo || !nombreDeSolicitudValido(nombre)) {
        return responder(
          draft.correo
            ? "Necesito tu *nombre completo* (nombre y apellido, sin números). O escribe *NO* para cancelar."
            : "Necesito tu *nombre completo* (nombre y apellido) y un *correo válido* en un solo mensaje (ejemplo: *Carlos Ruiz López, carlos@correo.com*). O escribe *NO* para cancelar.",
          "invitar_brigadista"
        );
      }
      if (await correoYaUsado(correo)) {
        await limpiarSesion(conv.id);
        return responder("Ese correo ya tiene una cuenta o solicitud en revisión. Entra en Jalisco OS o usa otro correo.", "invitar_brigadista");
      }
      // Antes de crear la cuenta se confirma el nombre: así lo verá su líder y así se le saluda siempre.
      // Va en su propio paso (no «confirmar», que es de los borradores del equipo).
      await guardarSesion(conv.id, null, "unirme_brigada", "confirmar_nombre", {
        hostUserId: draft.hostUserId,
        hostName: draft.hostName,
        nombre,
        correo
      });
      return responder(`¿Tu nombre es *${nombre}*? Así lo verá quien te invitó. Contesta *SI* o *NO*.`, "invitar_brigadista");
    } else if (sesionActiva.flowType === "unirme_brigada" && sesionActiva.step === "confirmar_nombre") {
      const draft = JSON.parse(sesionActiva.draftEncrypted) as { hostUserId: string; hostName: string; nombre: string; correo: string };
      const respuesta = extraerRespuestaConfirmacion(textoOriginal);
      if (respuesta === "no") {
        await guardarSesion(conv.id, null, "unirme_brigada", "pedir_datos", {
          hostUserId: draft.hostUserId,
          hostName: draft.hostName,
          correo: draft.correo
        });
        return responder(
          "De acuerdo. Escríbeme tu *nombre completo* como quieres que aparezca (nombre y apellido). O escribe *NO* para cancelar.",
          "invitar_brigadista"
        );
      }
      if (respuesta !== "si") {
        return responder(`Contesta *SI* si tu nombre es *${draft.nombre}*, o *NO* para corregirlo.`, "invitar_brigadista");
      }
      // Pudo darse de alta con ese correo mientras contestaba.
      if (await correoYaUsado(draft.correo)) {
        await limpiarSesion(conv.id);
        return responder("Ese correo ya tiene una cuenta o solicitud en revisión. Entra en Jalisco OS o usa otro correo.", "invitar_brigadista");
      }
      const [rolBrig] = await db.select({ id: schema.roles.id }).from(schema.roles).where(eq(schema.roles.key, "visit_responsible")).limit(1);
      if (!rolBrig) return responder("No se pudo procesar la solicitud en este momento.", "invitar_brigadista");

      const [equipo] = await db
        .select({ id: schema.teams.id, name: schema.teams.name, municipality: schema.teams.municipality })
        .from(schema.teams)
        .where(eq(schema.teams.leaderId, draft.hostUserId))
        .limit(1);

      const municipioAnfitrion = (await municipioDelUsuario(draft.hostUserId)) ?? buscarMunicipio(equipo?.municipality)?.name ?? null;
      const newUserId = crypto.randomUUID();
      const personalSlug = await generateUniquePersonalSlug(draft.nombre);
      const passwordHash = await hashPassword(crypto.randomBytes(24).toString("base64url"));

      await db.transaction(async (tx) => {
        await tx.insert(schema.userProfiles).values({
          id: newUserId,
          email: draft.correo,
          displayName: draft.nombre.slice(0, 120),
          phone: tel10,
          phoneHash: huellaPrincipal,
          passwordHash,
          roleId: rolBrig.id,
          personalSlug,
          invitedByUserId: draft.hostUserId,
          parentEnlaceId: draft.hostUserId,
          ...(municipioAnfitrion ? { municipality: municipioAnfitrion } : {}),
          status: "pending",
          version: 1
        });
        if (equipo) {
          await tx.insert(schema.teamMembers).values({ teamId: equipo.id, userId: newUserId }).onConflictDoNothing();
        }
      });

      await encolarAlertaSolicitudBrigada({
        solicitudUserId: newUserId,
        nombreSolicitante: draft.nombre,
        anfitrionUserId: draft.hostUserId,
        equipoNombre: equipo?.name ?? null
      }).catch(() => {});

      await limpiarSesion(conv.id);
      return responder(
        `✅ ¡Solicitud enviada! *${draft.hostName}* recibió un aviso para aceptarte${equipo ? ` en *${equipo.name}*` : ""}. En cuanto te apruebe te llegará aquí tu enlace para elegir contraseña y entrar.`,
        "invitar_brigadista"
      );
    } else if (sesionActiva.flowType === "auto_registro" && sesionActiva.step === "pedir_datos") {
      if (extraerRespuestaConfirmacion(textoOriginal) === "no") {
        await limpiarSesion(conv.id);
        return responder("Cancelado 👍. Cuando gustes volver a registrarte aquí estoy.", "auto_registro");
      }
      const draft = JSON.parse(sesionActiva.draftEncrypted) as { hostUserId?: string | null };
      const muni = resolverMunicipio(textoOriginal);
      const partes = textoOriginal.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
      const nombre = (partes[0] ?? textoOriginal).slice(0, 120);
      const colonia = partes[1] ?? "Por identificar";
      const resTxt = await ejecutarBorradorConfirmado(
        {
          id: sesionActiva.id,
          flowType: "auto_registro",
          clientRequestId: sesionActiva.clientRequestId,
          draftEncrypted: JSON.stringify({ ...draft, nombre, colonia, municipio: muni })
        },
        null,
        null,
        tel10,
        ciudadano?.id ?? null
      );
      await limpiarSesion(conv.id);
      return responder(resTxt, "auto_registro");
    }
  }

  // 6. Nivel 2: Interpretación multimodal (Gemini API o respaldo local determinista)
  const municipioPorDefecto = usuarioEquipo ? await municipioDelUsuario(usuarioEquipo.id) : null;
  const interpretacion = await interpretarMensajeWhatsapp({
    texto: textoOriginal,
    esEquipo: Boolean(usuarioEquipo),
    municipioPorDefecto,
    mediaBase64: entrada.mediaBase64,
    mediaMimeType: entrada.mediaMimeType
  });
  // La IA entendió que pide la baja con otras palabras («ya no me manden nada»): se registra igual que
  // el comando. Antes solo se le contestaba y se le seguía escribiendo.
  if (interpretacion.intencion === "baja") return darDeBaja(interpretacion.fuente);

  // Resolver sección electoral si adjuntó pin GPS
  let seccionGps: { sectionId: string; sectionNum: number; municipality: string | null } | null = null;
  if (typeof entrada.latitude === "number" && typeof entrada.longitude === "number") {
    seccionGps = await resolverSeccionPorGps(entrada.latitude, entrada.longitude);
    if (seccionGps) {
      if (!interpretacion.entidades.seccion) interpretacion.entidades.seccion = seccionGps.sectionNum;
      if (!interpretacion.entidades.municipio && seccionGps.municipality) interpretacion.entidades.municipio = seccionGps.municipality;
    }
  }

  // Anotar la clasificación de IA en el mensaje guardado
  await db
    .update(msgs)
    .set({
      aiIntent: interpretacion.intencion,
      aiConfidence: interpretacion.confianza,
      aiExtractedEncrypted: JSON.stringify({
        entidades: interpretacion.entidades,
        transcripcion: interpretacion.transcripcion ?? null,
        fuente: interpretacion.fuente
      })
    })
    .where(eq(msgs.id, mensajeGuardado!.id));

  // 7. Enrutamiento según intención y carril

  if (usuarioEquipo && alcance && actor) {
    if (interpretacion.intencion === "ayuda") {
      return responder(textoAyudaEquipo(alcance.isAdmin), "ayuda", interpretacion.fuente);
    }

    if (interpretacion.intencion === "saludo") {
      const primero = nombreParaSaludo(usuarioEquipo.displayName) || usuarioEquipo.displayName;
      return responder(
        `¡Hola, *${primero}*! 👋 Listo para trabajar.\nPuedes mandarme un alta de ciudadano, una incidencia (con foto o GPS), una petición, */agenda*, */invitar* o */ayuda*.`,
        "saludo",
        interpretacion.fuente
      );
    }

    if (interpretacion.intencion === "consultar_agenda") {
      const rec = await recordatoriosDe(alcance);
      if (rec.totalVencidas === 0 && rec.totalProximas === 0) {
        return responder(`📅 *Tu Agenda está al día*, ${nombreParaSaludo(usuarioEquipo.displayName)}. No tienes actividades vencidas ni en las próximas 24 h.\n${urlBaseDeLaApp()}/equipo`, "consultar_agenda", interpretacion.fuente);
      }
      const lineas = [`📅 *Resumen de tu Agenda*`, `• Vencidas: *${rec.totalVencidas}*`, `• Próximas 24 h: *${rec.totalProximas}*`];
      for (const a of [...rec.vencidas.slice(0, 3), ...rec.proximas.slice(0, 3)]) {
        lineas.push(`  - ${a.title}${a.lugar ? ` (${a.lugar})` : ""}`);
      }
      lineas.push("", `Abrir Agenda: ${urlBaseDeLaApp()}/equipo`);
      return responder(lineas.join("\n"), "consultar_agenda", interpretacion.fuente);
    }

    if (interpretacion.intencion === "invitar_brigadista") {
      const [u] = await db
        .select({ slug: schema.userProfiles.personalSlug })
        .from(schema.userProfiles)
        .where(eq(schema.userProfiles.id, usuarioEquipo.id))
        .limit(1);
      const slug = u?.slug || "equipo";
      const enlaceWeb = `${urlBaseDeLaApp()}/unirme/${slug}`;
      return responder(
        [
          "🤝 *Comparte esta invitación para sumar a alguien a tu brigada:*",
          `• Por WhatsApp: que envíe aquí el texto *UNIRME-${slug}*`,
          `• Por formulario web: ${enlaceWeb}`,
          "",
          "Cuando se registre te llegará un aviso aquí para aprobarlo con un mensaje."
        ].join("\n"),
        "invitar_brigadista",
        interpretacion.fuente
      );
    }

    if (interpretacion.intencion === "crear_ciudadano") {
      const e = interpretacion.entidades;
      if (!e.nombre) {
        return responder(
          "Entendí que quieres registrar un ciudadano, pero me faltó el *nombre*. Escríbeme por ejemplo:\n*Alta María Pérez López, tel 3312345678, col. Centro, Tonalá*",
          "crear_ciudadano",
          interpretacion.fuente
        );
      }
      const nombreCompleto = [e.nombre, e.apellidoPaterno, e.apellidoMaterno].filter(Boolean).join(" ");
      await guardarSesion(conv.id, actor.actorId, "crear_ciudadano", "confirmar", {
        entidades: e,
        latitude: entrada.latitude,
        longitude: entrada.longitude,
        mediaFileName: entrada.mediaFileName,
        confirmarRepetido: aclaroGuardarRepetido(textoOriginal)
      });
      const lineas = [
        "📋 *Confirma los datos del ciudadano:*",
        `• Nombre: *${nombreCompleto}*`,
        e.telefono ? `• Teléfono: ${e.telefono}` : null,
        e.domicilio ? `• Domicilio: ${e.domicilio}` : null,
        e.colonia || e.municipio ? `• Zona: ${[e.colonia, e.municipio].filter(Boolean).join(", ")}` : null,
        e.seccion ? `• Sección: ${e.seccion}` : null,
        e.diaNacimiento && e.mesNacimiento ? `• Cumpleaños: ${e.diaNacimiento}/${e.mesNacimiento}${e.anioNacimiento ? `/${e.anioNacimiento}` : ""}` : null,
        e.articuloApoyo ? `• Apoyo: ${e.articuloApoyo}` : null,
        "",
        "Responde *SI* para guardar o *NO* para cancelar."
      ].filter((x): x is string => Boolean(x));
      return responder(lineas.join("\n"), "crear_ciudadano", interpretacion.fuente);
    }

    if (interpretacion.intencion === "registrar_incidencia") {
      const e = interpretacion.entidades;
      const tieneUbicacion = typeof entrada.latitude === "number" && typeof entrada.longitude === "number";
      await guardarSesion(conv.id, actor.actorId, "registrar_incidencia", tieneUbicacion ? "confirmar" : "pedir_ubicacion", {
        entidades: { ...e, descripcion: e.descripcion || interpretacion.transcripcion || textoOriginal },
        latitude: entrada.latitude,
        longitude: entrada.longitude,
        sectionId: seccionGps?.sectionId ?? null,
        mediaFileName: entrada.mediaFileName
      });
      if (!tieneUbicacion) {
        return responder(
          "📍 Para ponerla en el mapa necesito la *ubicación*. Mándamela ahora (📎 → Ubicación) y te pido confirmar. Escribe *NO* para cancelar.",
          "registrar_incidencia",
          interpretacion.fuente
        );
      }
      return responder(textoConfirmarIncidencia(e, e.descripcion || interpretacion.transcripcion || textoOriginal, Boolean(entrada.mediaFileName)), "registrar_incidencia", interpretacion.fuente);
    }

    if (interpretacion.intencion === "registrar_peticion") {
      const e = interpretacion.entidades;
      await guardarSesion(conv.id, actor.actorId, "registrar_peticion", "confirmar", {
        entidades: { ...e, descripcion: e.descripcion || interpretacion.transcripcion || textoOriginal },
        latitude: entrada.latitude,
        longitude: entrada.longitude,
        mediaFileName: entrada.mediaFileName
      });
      return responder(
        [
          "🗣️ *Confirma la petición para Escucha Social:*",
          `• Detalle: ${e.descripcion || interpretacion.transcripcion || textoOriginal}`,
          e.municipio ? `• Municipio: ${e.municipio}` : null,
          "",
          "Responde *SI* para guardar o *NO* para cancelar."
        ]
          .filter((x): x is string => Boolean(x))
          .join("\n"),
        "registrar_peticion",
        interpretacion.fuente
      );
    }

    if (interpretacion.intencion === "registrar_utilidad") {
      const e = interpretacion.entidades;
      await guardarSesion(conv.id, actor.actorId, "registrar_utilidad", "confirmar", { entidades: e });
      return responder(
        [
          "📦 *Confirma el apoyo/utilidad:*",
          `• Artículo: *${e.articuloApoyo || "Por definir"}*`,
          e.telefono ? `• Teléfono del ciudadano: ${e.telefono}` : "• Falta el teléfono del ciudadano para ligarlo.",
          "",
          "Responde *SI* para guardar o *NO* para cancelar."
        ].join("\n"),
        "registrar_utilidad",
        interpretacion.fuente
      );
    }

    if (interpretacion.intencion === "crear_usuario") {
      if (!alcance.isAdmin) {
        return responder("Solo administración puede crear cuentas nuevas directamente. Usa `/invitar` para sumar gente a tu brigada.", "crear_usuario", interpretacion.fuente);
      }
      const e = interpretacion.entidades;
      if (!e.nombre || !e.correo) {
        return responder("Para crear una cuenta necesito al menos *nombre* y *correo*. Ejemplo:\n`/crear-usuario Laura Gómez, laura@correo.com, capturista, Tonalá`", "crear_usuario", interpretacion.fuente);
      }
      await guardarSesion(conv.id, actor.actorId, "crear_usuario", "confirmar", { entidades: e });
      return responder(
        [
          "👤 *Confirma la creación de cuenta:*",
          `• Nombre: *${[e.nombre, e.apellidoPaterno, e.apellidoMaterno].filter(Boolean).join(" ")}*`,
          `• Correo: ${e.correo}`,
          `• Rol: ${e.rolUsuario || "visit_responsible"}`,
          e.municipio ? `• Municipio: ${e.municipio}` : null,
          e.telefono ? `• WhatsApp para enlace: ${e.telefono}` : null,
          "",
          "_(Por seguridad, la persona elegirá su contraseña desde un enlace de un solo uso.)_",
          "Responde *SI* para crear o *NO* para cancelar."
        ]
          .filter((x): x is string => Boolean(x))
          .join("\n"),
        "crear_usuario",
        interpretacion.fuente
      );
    }

    return responder(
      interpretacion.respuestaSugerida || `Recibí tu mensaje. Escribe */ayuda* para ver cómo registrar ciudadanos, incidencias, peticiones o consultar tu agenda.`,
      interpretacion.intencion,
      interpretacion.fuente
    );
  }

  // --- Carril Ciudadano ---
  // Una emergencia o «quiero hablar con alguien» va primero: «emergencia, hay un incendio» también se
  // entiende como reporte de incidencia, y antes se quedaba con la respuesta genérica sin avisar a nadie.
  if (interpretacion.intencion === "hablar_con_humano" || interpretacion.urgencia === "emergencia") {
    const emergencia = interpretacion.urgencia === "emergencia";
    // Solo se dice «ya avisamos» si de verdad salió un aviso a alguien que puede atenderlo. Desde el
    // simulador no se avisa a nadie: una emergencia de prueba no despierta a la administración.
    const avisados = entrada.modoSimulacion
      ? 0
      : await encolarAvisoMensajeCiudadano({ conversationId: conv.id, municipalityId: conv.municipalityId ?? null, emergencia });
    const base = avisados > 0
      ? "Entendido 🙌. Ya avisamos al equipo para que alguien te responda por aquí lo antes posible."
      : "Entendido 🙌. Guardamos tu mensaje; alguien del equipo lo revisará y te responderá por aquí.";
    return responder(
      emergencia ? `${base}\n\n🚨 Si tu vida o la de alguien está en riesgo, llama al *911*.` : base,
      "hablar_con_humano",
      interpretacion.fuente
    );
  }

  if (interpretacion.intencion === "auto_registro") {
    await guardarSesion(conv.id, null, "auto_registro", "pedir_datos", {});
    return responder(
      "¡Con gusto te registramos! 🙌 Respóndeme en un mensaje tu *nombre completo, tu colonia y municipio* (ejemplo: *Ana López, col. Centro, Tonalá*).",
      "auto_registro",
      interpretacion.fuente
    );
  }

  if (interpretacion.intencion === "registrar_incidencia") {
    if (interpretacion.camposFaltantes.includes("descripcion")) {
      return responder(
        "🚧 Cuéntame en un mensaje qué problema hay en tu calle (por ejemplo: *bache, fuga de agua o luminaria apagada*), tu *colonia y municipio*, y si puedes adjunta una *foto* o tu *ubicación*.",
        "registrar_incidencia",
        interpretacion.fuente
      );
    }
    // Del vecino que no es del equipo no se crea una incidencia: el mensaje queda en la bandeja de
    // WhatsApp. No se le promete que «un coordinador ya lo tiene».
    return responder(
      "✅ Guardamos tu reporte en nuestra bandeja de WhatsApp; el equipo lo revisa y te escribe por aquí si necesita algo más. Si puedes, mándanos tu *colonia* o una *foto*.",
      "registrar_incidencia",
      interpretacion.fuente
    );
  }

  if (interpretacion.intencion === "registrar_peticion") {
    if (interpretacion.camposFaltantes.includes("descripcion")) {
      return responder(
        "🗣️ Cuéntame en un mensaje cuál es tu petición o qué apoyo necesitas, junto con tu *colonia y municipio*, para anotarlo y darte seguimiento.",
        "registrar_peticion",
        interpretacion.fuente
      );
    }
    return responder(
      "✅ Guardamos tu petición en nuestra bandeja de WhatsApp; el equipo la revisa y te escribe por aquí si necesita algo más.",
      "registrar_peticion",
      interpretacion.fuente
    );
  }



  return responder(
    interpretacion.respuestaSugerida || textoBienvenidaCiudadano(),
    interpretacion.intencion,
    interpretacion.fuente
  );
}
