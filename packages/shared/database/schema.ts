import {
  type AnyPgColumn,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { customType } from "drizzle-orm/pg-core";
import { encryptData, decryptData } from "./crypto.js";

export const encryptedText = customType<{ data: string; driverData: string }>({
  dataType() {
    return "text";
  },
  toDriver(value) {
    if (value == null) return null as any;
    return encryptData(value) as any;
  },
  fromDriver(value) {
    if (value == null) return null as any;
    return decryptData(value) as any;
  }
});

/**
 * Los 125 municipios de Jalisco y la fila especial «General (estatal)» (migración 0022).
 *
 * Es la llave de municipio de personas, equipos, ciudadanos, incidencias, almacenes, catálogo, escucha
 * y prospectos. Antes el municipio era un texto libre en cada tabla —en `contacts`, cifrado—: entraban
 * «TONALA», «Zapopan Jal.» o «Tlaquepaque», y no se podía filtrar en SQL. Lo que no se pudo ubicar va a
 * General, a la vista y reasignable en «Sin municipio»; nunca en nulo.
 */
export const municipalities = pgTable(
  "municipalities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Nombre oficial del INE, el mismo de `electoral_sections.municipality`. */
    name: text("name").notNull(),
    /** Minúsculas, sin acentos ni signos (`municipio_clave()` en la base). */
    clave: text("clave").notNull(),
    kind: text("kind").notNull().default("municipio"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("municipalities_name_idx").on(table.name),
    uniqueIndex("municipalities_clave_idx").on(table.clave),
    check("municipalities_kind_check", sql`${table.kind} IN ('municipio', 'general')`)
  ]
);

/**
 * Llave de municipio obligatoria. Si la aplicación no la trae, la pone la base con las reglas de la
 * migración 0022 (la sección, quien registra…, y si nada, General): por eso no se exige al insertar.
 */
const llaveDeMunicipio = () =>
  uuid("municipality_id")
    .notNull()
    .references(() => municipalities.id)
    .$defaultFn(() => sql`default`);

export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [uniqueIndex("roles_key_unique").on(table.key)]
);

export const userProfiles = pgTable(
  "user_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    authUserId: text("auth_user_id"),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    passwordHash: text("password_hash"),
    roleId: uuid("role_id").notNull().references(() => roles.id),
    accessType: text("access_type").notNull().default("conexion"), // 'coordinacion', 'enlace', 'conexion'
    invitedByUserId: uuid("invited_by_user_id"),
    parentEnlaceId: uuid("parent_enlace_id"),
    personalSlug: text("personal_slug"),
    // Cifrado en reposo, igual que el de los contactos. Un líder necesita poder
    // localizar a la gente de su brigada sin salirse del sistema.
    phone: encryptedText("phone"),
    /** Huella HMAC del teléfono del integrante (0032), para identificarlo sin descifrar. */
    phoneHash: text("phone_hash"),
    /** Huella del WhatsApp verificado desde `/perfil` (0032): solo una cuenta activa por número. */
    whatsappVerifiedPhoneHash: text("whatsapp_verified_phone_hash"),
    whatsappVerifiedAt: timestamp("whatsapp_verified_at", { withTimezone: true }),
    /** Preferencias de alertas por WhatsApp y horario silencioso (0032). */
    whatsappAlertPrefs: jsonb("whatsapp_alert_prefs"),
    // Municipio al que pertenece la persona. De aquí salen la marca de la aplicación y el
    // municipio con el que abre el mapa: el sistema deja de ser "de Tonalá" y pasa a ser el
    // del municipio de quien lo usa. Sin dato propio se hereda el del equipo; ver
    // municipioDelUsuario en apps/web/src/lib/municipio-usuario.ts.
    /**
     * Donde vive la persona (0025): se pide al registrarse por el QR de brigada o en el auto-registro.
     * No es `municipality`, que es donde trabaja y decide qué ve y quién la gobierna.
     */
    homeAddress: encryptedText("home_address"),
    homeColony: encryptedText("home_colony"),
    homeMunicipality: text("home_municipality"),
    municipality: text("municipality"),
    /** Llave de municipio (0022). El texto de al lado se conserva hasta la etapa 8. */
    municipalityId: llaveDeMunicipio(),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    // Foto de perfil: la URL de un archivo que subió la propia persona (`/api/uploads/…`). Sin
    // ella, la barra lateral y la ficha pintan iniciales. Migración 0021.
    photoUrl: text("photo_url"),
    /**
     * El administrador maestro (MOM, migración 0023): una cuenta de administración que gobierna los
     * 125 municipios. Uno solo (índice único) y siempre en General. Se nombra desde el servidor, nunca
     * desde la aplicación.
     */
    isMasterAdmin: boolean("is_master_admin").notNull().default(false),
    /**
     * Meta del día que le puso quien manda sobre la persona (0026): acciones al día, de 1 a 200. Sin
     * ella, la persona elige su ritmo en su teléfono sobre la meta de su rol. Ver `lib/meta-del-lider.ts`.
     */
    dailyGoal: smallint("daily_goal"),
    dailyGoalSetByUserId: uuid("daily_goal_set_by_user_id"),
    dailyGoalSetAt: timestamp("daily_goal_set_at", { withTimezone: true }),
    /**
     * Sube con cada cambio de rol, estado, contraseña o marca de maestro —y de municipio, si es
     * administración— (disparador de la 0023). Una sesión abierta con otra versión deja de valer.
     */
    sessionVersion: integer("session_version").notNull().default(1),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("user_profiles_un_solo_maestro_idx").on(sql`(true)`).where(sql`${table.isMasterAdmin}`),
    index("user_profiles_photo_url_idx").on(table.photoUrl).where(sql`${table.photoUrl} IS NOT NULL`),
    uniqueIndex("user_profiles_email_unique").on(table.email),
    // El login busca por `lower(email)`: sin un índice sobre esa expresión recorría la tabla en
    // cada intento, y el único sobre `email` crudo dejaba coexistir "Ana@x" y "ana@x". Migración
    // 0019. Si en una base ya hubiera correos repetidos por mayúsculas, la migración crea en su
    // lugar `user_profiles_email_lower_idx` (no único) para no bloquear el despliegue, y
    // `pnpm db:migrate` los informa: unir dos cuentas es una decisión humana.
    uniqueIndex("user_profiles_email_lower_unique").on(sql`lower(${table.email})`),
    uniqueIndex("user_profiles_auth_user_id_unique").on(table.authUserId),
    uniqueIndex("user_profiles_slug_unique").on(table.personalSlug)
  ]
);

export const catalogVersions = pgTable(
  "catalog_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    catalogType: text("catalog_type").notNull(),
    sourceName: text("source_name").notNull(),
    sourceVersion: text("source_version").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("catalog_versions_source_unique").on(
      table.catalogType,
      table.sourceName,
      table.sourceVersion
    )
  ]
);

export const colonies = pgTable(
  "colonies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    catalogVersionId: uuid("catalog_version_id").notNull().references(() => catalogVersions.id),
    name: text("name").notNull(),
    postalCode: text("postal_code"),
    municipality: text("municipality"),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [uniqueIndex("colonies_catalog_name_muni_unique").on(table.catalogVersionId, table.name, table.municipality)]
);

export const electoralSections = pgTable("electoral_sections", {
  id: uuid("id").primaryKey().defaultRandom(),
  sectionNum: integer("section_num").notNull().unique(),
  municipality: text("municipality"),
  /** Llave de municipio (0022), sacada de su nombre. Nula si la sección no tiene municipio. */
  municipalityId: uuid("municipality_id").references(() => municipalities.id),
  districtFederal: integer("district_federal"),
  districtLocal: integer("district_local"),
  geomJson: jsonb("geom_json"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

/**
 * Resultados electorales y prioridad operativa por sección, tomados del atlas que la
 * campaña trabaja en papel. Tabla aparte y con llave por número de sección: el atlas cubre
 * secciones que pueden no tener cartografía cargada todavía, y son datos de una fuente
 * externa citable, no agregados que calcule la aplicación.
 */
export const sectionElectoralResults = pgTable("section_electoral_results", {
  sectionNum: integer("section_num").primaryKey(),
  priority: text("priority").notNull(),
  mainColony: text("main_colony"),
  pollingPlaceReference: text("polling_place_reference"),
  votesPan: integer("votes_pan").notNull().default(0),
  votesMorena: integer("votes_morena").notNull().default(0),
  votesMc: integer("votes_mc").notNull().default(0),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey(),
    displayName: text("display_name").notNull(),
    status: text("status").notNull().default("active"),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    version: integer("version").notNull().default(1),

    // CRM Extended Fields
    referredByUserId: uuid("referred_by_user_id").references(() => userProfiles.id),
    sectionId: uuid("section_id").references(() => electoralSections.id),
    firstName: encryptedText("first_name"),
    lastName: encryptedText("last_name"),
    maternalLastName: encryptedText("maternal_last_name"),
    birthDate: timestamp("birth_date", { withTimezone: true }),
    /** ¿El año de `birthDate` es real? Sin año capturado se guarda el 2000 y esto va en falso (D4, 0024). */
    birthYearKnown: boolean("birth_year_known").notNull().default(true),
    phone: encryptedText("phone"),
    // Huella del teléfono (HMAC con subllave derivada de la de cifrado): permite encontrar un
    // teléfono sin descifrar el padrón. Texto en claro a propósito —no revela el número sin la
    // llave— y NO única: el alta interna nunca deduplicó y hay números compartidos legítimos, como
    // el de una familia. La calcula `huellaDeTelefono` al escribir; migración 0019.
    phoneHash: text("phone_hash"),
    email: encryptedText("email"),
    address: encryptedText("address"),
    addressNumber: encryptedText("address_number"),
    colony: encryptedText("colony"),
    municipality: encryptedText("municipality"),
    /** Llave de municipio (0022): la de su sección, y sin sección la de quien lo registró. El texto
     *  cifrado de al lado no se puede consultar en SQL; se conserva hasta la etapa 8. */
    municipalityId: llaveDeMunicipio(),
    profession: encryptedText("profession"),
    companyOrWork: encryptedText("company_or_work"),
    yearsKnown: integer("years_known"),
    skill: encryptedText("skill"),
    availability: encryptedText("availability"),
    interests: encryptedText("interests"),
    pastSupport: encryptedText("past_support"),

    // New Fields (ElApp Primera Etapa)
    origin: text("origin").default("toca_toca"),
    actualContactUserId: uuid("actual_contact_user_id").references(() => userProfiles.id),
    firstContactDate: timestamp("first_contact_date", { withTimezone: true }),
    preferredContactMethod: text("preferred_contact_method"),
    preferredContactTime: text("preferred_contact_time"),
    panMilitancy: text("pan_militancy").default("no_registrada"),
    panMilitancyVerifiedAt: timestamp("pan_militancy_verified_at", { withTimezone: true }),
    knowMeBetter: encryptedText("know_me_better"),
    bardaPhotoUrl: text("barda_photo_url"),
    exactLatitude: doublePrecision("exact_latitude"),
    exactLongitude: doublePrecision("exact_longitude"),
    // Clave que genera el teléfono por formulario: un doble toque o un reintento tras un corte de
    // señal devuelve el ciudadano ya creado en vez de crear otro. Migración 0021.
    clientRequestId: uuid("client_request_id"),
    // Consentimiento y actividad en el canal de WhatsApp (migración 0032).
    whatsappOptIn: boolean("whatsapp_opt_in").notNull().default(false),
    whatsappOptInAt: timestamp("whatsapp_opt_in_at", { withTimezone: true }),
    whatsappOptInSource: text("whatsapp_opt_in_source"),
    whatsappOptOutAt: timestamp("whatsapp_opt_out_at", { withTimezone: true }),
    whatsappLastInboundAt: timestamp("whatsapp_last_inbound_at", { withTimezone: true })
  },
  (table) => [
    uniqueIndex("contacts_client_request_idx").on(table.clientRequestId).where(sql`${table.clientRequestId} IS NOT NULL`),
    index("contacts_barda_photo_url_idx").on(table.bardaPhotoUrl).where(sql`${table.bardaPhotoUrl} IS NOT NULL`),
    check("contacts_status_check", sql`${table.status} IN ('active', 'inactive')`),
    check("contacts_version_check", sql`${table.version} >= 1`),
    index("contacts_created_by_user_idx").on(table.createdByUserId),
    index("contacts_referred_by_user_idx").on(table.referredByUserId),
    index("contacts_section_idx").on(table.sectionId),
    index("contacts_actual_contact_user_idx").on(table.actualContactUserId),
    index("contacts_phone_hash_idx").on(table.phoneHash).where(sql`${table.phoneHash} IS NOT NULL`),
    // Las filas con teléfono y todavía sin huella: el alta pública las revisa aparte mientras el
    // relleno no termina. Con este índice, comprobar que ya no queda ninguna no recorre la tabla.
    index("contacts_phone_hash_pending_idx").on(table.id).where(sql`${table.phoneHash} IS NULL AND ${table.phone} IS NOT NULL`)
  ]
);

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Sin autor: se hizo desde la consola del servidor (`pnpm admin:rescatar`). Migración 0023. */
  actorUserId: uuid("actor_user_id").references(() => userProfiles.id),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  beforeData: jsonb("before_data"),
  afterData: jsonb("after_data"),
  correlationId: text("correlation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const sectionColonies = pgTable(
  "section_colonies",
  {
    sectionId: uuid("section_id")
      .notNull()
      .references(() => electoralSections.id),
    colonyId: uuid("colony_id")
      .notNull()
      .references(() => colonies.id)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sectionId, table.colonyId] })
  })
);

export const transactionalOutbox = pgTable(
  "transactional_outbox",
  {
    eventId: uuid("event_id").primaryKey(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    eventName: text("event_name").notNull(),
    eventVersion: integer("event_version").notNull(),
    payload: jsonb("payload").notNull(),
    metadata: jsonb("metadata").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by")
  },
  (table) => [
    check(
      "transactional_outbox_status_check",
      sql`${table.status} IN ('pending', 'processing', 'processed', 'dead_letter')`
    ),
    check("transactional_outbox_attempts_check", sql`${table.attempts} >= 0`)
  ]
);

export const outboxConsumerReceipts = pgTable(
  "outbox_consumer_receipts",
  {
    eventId: uuid("event_id").notNull().references(() => transactionalOutbox.eventId),
    consumerName: text("consumer_name").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull(),
    resultMetadata: jsonb("result_metadata")
  },
  (table) => [
    uniqueIndex("outbox_consumer_receipts_pk").on(table.eventId, table.consumerName),
    check("outbox_consumer_receipts_consumer_name_check", sql`length(trim(${table.consumerName})) > 0`)
  ]
);

export const processedEventLog = pgTable(
  "processed_event_log",
  {
    eventId: uuid("event_id").notNull().references(() => transactionalOutbox.eventId),
    consumerName: text("consumer_name").notNull(),
    eventName: text("event_name").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull()
  },
  (table) => [
    uniqueIndex("processed_event_log_pk").on(table.eventId, table.consumerName),
    check("processed_event_log_consumer_name_check", sql`length(trim(${table.consumerName})) > 0`)
  ]
);

export const projectionStates = pgTable(
  "projection_states",
  {
    projectionName: text("projection_name").notNull(),
    projectionVersion: text("projection_version").notNull(),
    status: text("status").notNull().default("active"),
    lastProcessedEventId: text("last_processed_event_id"),
    lastProcessedEventCreatedAt: timestamp("last_processed_event_created_at", { withTimezone: true }),
    lastProcessedAt: timestamp("last_processed_at", { withTimezone: true }),
    rebuildStartedAt: timestamp("rebuild_started_at", { withTimezone: true }),
    rebuildCompletedAt: timestamp("rebuild_completed_at", { withTimezone: true }),
    failureCount: integer("failure_count").notNull().default(0),
    lastError: text("last_error"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({ columns: [table.projectionName, table.projectionVersion], name: "projection_states_pk" }),
    index("projection_states_status_idx").on(table.status),
    check("projection_states_name_check", sql`length(trim(${table.projectionName})) > 0`),
    check("projection_states_version_text_check", sql`length(trim(${table.projectionVersion})) > 0`),
    check(
      "projection_states_status_check",
      sql`${table.status} IN ('active', 'rebuilding', 'paused', 'failed', 'deprecated')`
    ),
    check("projection_states_failure_count_check", sql`${table.failureCount} >= 0`),
    check("projection_states_version_check", sql`${table.version} >= 1`),
    check(
      "projection_states_checkpoint_pair_check",
      sql`(
        (${table.lastProcessedEventId} IS NULL AND ${table.lastProcessedEventCreatedAt} IS NULL)
        OR
        (${table.lastProcessedEventId} IS NOT NULL AND ${table.lastProcessedEventCreatedAt} IS NOT NULL)
      )`
    )
  ]
);

export const projectionEventReceipts = pgTable(
  "projection_event_receipts",
  {
    projectionName: text("projection_name").notNull(),
    projectionVersion: text("projection_version").notNull(),
    eventId: text("event_id").notNull(),
    eventName: text("event_name").notNull(),
    eventVersion: text("event_version").notNull(),
    eventCreatedAt: timestamp("event_created_at", { withTimezone: true }).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      columns: [table.projectionName, table.projectionVersion, table.eventId],
      name: "projection_event_receipts_pk"
    }),
    index("projection_event_receipts_projection_idx").on(table.projectionName, table.projectionVersion),
    index("projection_event_receipts_event_created_at_idx").on(table.eventCreatedAt),
    check("projection_event_receipts_name_check", sql`length(trim(${table.projectionName})) > 0`),
    check("projection_event_receipts_version_check", sql`length(trim(${table.projectionVersion})) > 0`),
    check("projection_event_receipts_event_id_check", sql`length(trim(${table.eventId})) > 0`),
    check("projection_event_receipts_event_name_check", sql`length(trim(${table.eventName})) > 0`),
    check("projection_event_receipts_event_version_check", sql`length(trim(${table.eventVersion})) > 0`)
  ]
);

export const projectionRebuildReceipts = pgTable(
  "projection_rebuild_receipts",
  {
    rebuildId: text("rebuild_id").notNull(),
    projectionName: text("projection_name").notNull(),
    projectionVersion: text("projection_version").notNull(),
    eventId: text("event_id").notNull(),
    eventName: text("event_name").notNull(),
    eventVersion: text("event_version").notNull(),
    eventCreatedAt: timestamp("event_created_at", { withTimezone: true }).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      columns: [table.rebuildId, table.projectionName, table.projectionVersion, table.eventId],
      name: "projection_rebuild_receipts_pk"
    }),
    index("projection_rebuild_receipts_rebuild_idx").on(table.rebuildId),
    index("projection_rebuild_receipts_projection_idx").on(table.projectionName, table.projectionVersion),
    index("projection_rebuild_receipts_event_created_at_idx").on(table.eventCreatedAt),
    check("projection_rebuild_receipts_rebuild_id_check", sql`length(trim(${table.rebuildId})) > 0`),
    check("projection_rebuild_receipts_name_check", sql`length(trim(${table.projectionName})) > 0`),
    check("projection_rebuild_receipts_version_check", sql`length(trim(${table.projectionVersion})) > 0`),
    check("projection_rebuild_receipts_event_id_check", sql`length(trim(${table.eventId})) > 0`),
    check("projection_rebuild_receipts_event_name_check", sql`length(trim(${table.eventName})) > 0`),
    check("projection_rebuild_receipts_event_version_check", sql`length(trim(${table.eventVersion})) > 0`)
  ]
);

export const walkingSkeletonProjectionV1 = pgTable(
  "walking_skeleton_projection_v1",
  {
    projectionKey: text("projection_key").primaryKey(),
    contactRegisteredCount: integer("contact_registered_count").notNull().default(0),
    contactLinkedCount: integer("contact_linked_count").notNull().default(0),
    responsibleAssignedCount: integer("responsible_assigned_count").notNull().default(0),
    visitScheduledCount: integer("visit_scheduled_count").notNull().default(0),
    visitCompletedCount: integer("visit_completed_count").notNull().default(0),
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("walking_skeleton_projection_key_check", sql`length(trim(${table.projectionKey})) > 0`),
    check("walking_skeleton_projection_single_row_check", sql`${table.projectionKey} = 'global'`),
    check("walking_skeleton_projection_contact_registered_count_check", sql`${table.contactRegisteredCount} >= 0`),
    check("walking_skeleton_projection_contact_linked_count_check", sql`${table.contactLinkedCount} >= 0`),
    check("walking_skeleton_projection_responsible_assigned_count_check", sql`${table.responsibleAssignedCount} >= 0`),
    check("walking_skeleton_projection_visit_scheduled_count_check", sql`${table.visitScheduledCount} >= 0`),
    check("walking_skeleton_projection_visit_completed_count_check", sql`${table.visitCompletedCount} >= 0`),
    check("walking_skeleton_projection_version_check", sql`${table.version} >= 1`)
  ]
);

export const contactTerritory = pgTable(
  "contact_territory",
  {
    contactId: uuid("contact_id").primaryKey().references(() => contacts.id),
    colonyId: uuid("colony_id").notNull().references(() => colonies.id),
    territoryStatus: text("territory_status").notNull(),
    linkedByUserId: uuid("linked_by_user_id").notNull().references(() => userProfiles.id),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull(),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("contact_territory_status_check", sql`${table.territoryStatus} IN ('confirmed')`),
    check("contact_territory_version_check", sql`${table.version} >= 1`),
    index("contact_territory_colony_idx").on(table.colonyId),
    index("contact_territory_linked_by_user_idx").on(table.linkedByUserId)
  ]
);

export const contactAssignments = pgTable(
  "contact_assignments",
  {
    contactId: uuid("contact_id").primaryKey().references(() => contacts.id),
    assignedUserId: uuid("assigned_user_id").notNull().references(() => userProfiles.id),
    assignmentStatus: text("assignment_status").notNull(),
    assignedByUserId: uuid("assigned_by_user_id").notNull().references(() => userProfiles.id),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull(),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("contact_assignments_status_check", sql`${table.assignmentStatus} IN ('active', 'pending')`),
    check("contact_assignments_version_check", sql`${table.version} >= 1`),
    index("contact_assignments_assigned_user_idx").on(table.assignedUserId)
  ]
);

export const visits = pgTable(
  "visits",
  {
    id: uuid("id").primaryKey(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id),
    colonyId: uuid("colony_id").notNull().references(() => colonies.id),
    assignedUserId: uuid("assigned_user_id").notNull().references(() => userProfiles.id),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    visitLocationText: text("visit_location_text").notNull(),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedByUserId: uuid("completed_by_user_id").references(() => userProfiles.id),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("visits_status_check", sql`${table.status} IN ('scheduled', 'completed')`),
    check("visits_version_check", sql`${table.version} >= 1`),
    check("visits_location_text_check", sql`length(trim(${table.visitLocationText})) > 0`),
    check(
      "visits_completion_state_check",
      sql`(
        (${table.status} = 'scheduled' AND ${table.completedAt} IS NULL AND ${table.completedByUserId} IS NULL)
        OR
        (${table.status} = 'completed' AND ${table.completedAt} IS NOT NULL AND ${table.completedByUserId} IS NOT NULL)
      )`
    ),
    index("visits_contact_idx").on(table.contactId),
    index("visits_colony_idx").on(table.colonyId),
    index("visits_assigned_user_idx").on(table.assignedUserId),
    index("visits_created_by_user_idx").on(table.createdByUserId),
    // «Mi día», el total de la brigada y las medallas del Resumen cuentan los cierres por persona (0026).
    index("visits_completed_by_user_idx").on(table.completedByUserId).where(sql`${table.completedByUserId} IS NOT NULL`)
  ]
);

export const visitResults = pgTable(
  "visit_results",
  {
    visitId: uuid("visit_id").primaryKey().references(() => visits.id),
    structuredOutcome: text("structured_outcome").notNull(),
    summary: text("summary").notNull(),
    completedByUserId: uuid("completed_by_user_id").notNull().references(() => userProfiles.id),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull()
  },
  (table) => [
    check(
      "visit_results_outcome_check",
      sql`${table.structuredOutcome} IN ('successful', 'positive_commitment', 'no_contact', 'follow_up_required', 'rejected')`
    ),
    check("visit_results_summary_check", sql`length(trim(${table.summary})) > 0`)
  ]
);

/**
 * Opciones configurables de la bitácora: tipos de actividad y etiquetas. Se crean y se archivan
 * desde la aplicación; los ocho tipos que antes estaban en código son las primeras filas.
 * Archivar no borra: las actividades anteriores siguen mostrando la opción que usaron.
 */
export const activityCatalogOptions = pgTable(
  "activity_catalog_options",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    description: text("description"),
    color: text("color"),
    icon: text("icon"),
    sortOrder: integer("sort_order").notNull().default(0),
    incidentCategory: text("incident_category").notNull().default("brigada"),
    scope: text("scope").notNull().default("organization"),
    /** Llave de municipio (0022): la de quien creó la opción; las del sistema, General. */
    municipalityId: llaveDeMunicipio(),
    isSystem: boolean("is_system").notNull().default(false),
    createsVisit: boolean("creates_visit").notNull().default(false),
    createdByUserId: uuid("created_by_user_id").references(() => userProfiles.id),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedByUserId: uuid("archived_by_user_id").references(() => userProfiles.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("activity_catalog_options_kind_check", sql`${table.kind} IN ('type', 'tag', 'profile')`),
    check("activity_catalog_options_scope_check", sql`${table.scope} IN ('organization', 'network')`),
    check("activity_catalog_options_name_check", sql`length(trim(${table.name})) > 0`),
    index("activity_catalog_options_kind_idx").on(table.kind, table.sortOrder),
    index("activity_catalog_options_created_by_idx").on(table.createdByUserId)
    // El índice único por nombre normalizado y alcance es una expresión (CASE) y vive solo en la
    // migración 0017: activity_catalog_options_unique_name_idx.
  ]
);

export const eventReports = pgTable(
  "event_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    category: text("category").notNull(),
    municipality: text("municipality"),
    /** Llave de municipio (0022). El texto de al lado se conserva hasta la etapa 8. */
    municipalityId: llaveDeMunicipio(),
    district: text("district"),
    sectionId: uuid("section_id").references(() => electoralSections.id),
    assignedToUserId: uuid("assigned_to_user_id").references(() => userProfiles.id),
    // Una incidencia puede recaer en un equipo, en una persona, o en ambos: el
    // equipo responde por ella y la persona es quien la atiende. Separarlos evita
    // que la incidencia quede huérfana cuando el responsable individual causa baja.
    assignedTeamId: uuid("assigned_team_id").references(() => teams.id),
    eventDate: timestamp("event_date", { withTimezone: true }),
    status: text("status").notNull().default("active"),
    mediaUrls: jsonb("media_urls"),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // --- Bitácora de actividades (migración 0017). `category` sigue siendo la categoría de
    // incidencia que entiende el mapa; el tipo de actividad es otra cosa.
    activityTypeId: uuid("activity_type_id").references(() => activityCatalogOptions.id),
    outcome: text("outcome"),
    outcomeSummary: text("outcome_summary"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedByUserId: uuid("closed_by_user_id").references(() => userProfiles.id),
    cancelReason: text("cancel_reason"),
    locationText: text("location_text"),
    estimatedAttendees: integer("estimated_attendees"),
    contactId: uuid("contact_id").references(() => contacts.id),
    visitId: uuid("visit_id").references(() => visits.id),
    followUpOfId: uuid("follow_up_of_id").references((): AnyPgColumn => eventReports.id, { onDelete: "set null" }),
    clientRequestId: uuid("client_request_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("event_reports_outcome_check", sql`${table.outcome} IS NULL OR ${table.outcome} IN ('successful', 'positive_commitment', 'no_contact', 'follow_up_required', 'rejected')`),
    check("event_reports_attendees_check", sql`${table.estimatedAttendees} IS NULL OR ${table.estimatedAttendees} >= 0`),
    index("event_reports_activity_type_idx").on(table.activityTypeId),
    index("event_reports_contact_idx").on(table.contactId),
    index("event_reports_follow_up_of_idx").on(table.followUpOfId),
    uniqueIndex("event_reports_client_request_idx").on(table.clientRequestId).where(sql`${table.clientRequestId} IS NOT NULL`),
    uniqueIndex("event_reports_visit_idx").on(table.visitId).where(sql`${table.visitId} IS NOT NULL`),
    check("event_reports_category_check", sql`${table.category} IN ('emergencia', 'incidencia', 'mitin', 'propaganda', 'servicios', 'sospechoso', 'brigada', 'bache', 'alumbrado', 'fuga_agua', 'inundacion', 'basura', 'seguridad', 'lona_danada', 'otro')`),
    // `status` era texto libre mientras `category` sí estaba restringida, así que
    // cualquier ruta podía escribir un estado inventado y romper los filtros.
    // pendiente -> active -> in_progress -> resolved -> archived, y rechazada
    // como salida desde admisión. Ver lib/estados-incidencia.
    check("event_reports_status_check", sql`${table.status} IN ('pendiente', 'active', 'in_progress', 'resolved', 'archived', 'rechazada', 'cancelada')`),
    // El GeoJSON del mapa hace LEFT JOIN de event_reports por section_id para
    // cada sección; sin índice eso es un recorrido secuencial por sección.
    index("event_reports_section_idx").on(table.sectionId),
    index("event_reports_assigned_user_idx").on(table.assignedToUserId),
    // Los cierres de cada persona («Mi día», brigada y medallas del Resumen; 0026).
    index("event_reports_closed_by_user_idx").on(table.closedByUserId).where(sql`${table.closedByUserId} IS NOT NULL`),
    index("event_reports_assigned_team_idx").on(table.assignedTeamId),
    index("event_reports_status_idx").on(table.status),
    index("event_reports_category_idx").on(table.category),
    index("event_reports_event_date_idx").on(table.eventDate),
    // Qué registro usa un archivo subido, sin recorrer la tabla en cada foto (`/api/uploads`).
    index("event_reports_media_urls_idx").using("gin", sql`${table.mediaUrls} jsonb_path_ops`)
  ]
);

export const activityHistory = pgTable(
  "activity_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventReportId: uuid("event_report_id").notNull().references(() => eventReports.id, { onDelete: "cascade" }),
    actorUserId: uuid("actor_user_id").notNull().references(() => userProfiles.id),
    kind: text("kind").notNull(),
    note: text("note"),
    data: jsonb("data"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check(
      "activity_history_kind_check",
      sql`${table.kind} IN ('created', 'edited', 'note', 'rescheduled', 'reassigned', 'completed', 'cancelled', 'follow_up_created', 'archived', 'restored')`
    ),
    index("activity_history_report_idx").on(table.eventReportId, table.createdAt)
  ]
);

export const activityTagLinks = pgTable(
  "activity_tag_links",
  {
    eventReportId: uuid("event_report_id").notNull().references(() => eventReports.id, { onDelete: "cascade" }),
    optionId: uuid("option_id").notNull().references(() => activityCatalogOptions.id)
  },
  (table) => [
    primaryKey({ columns: [table.eventReportId, table.optionId], name: "activity_tag_links_pk" }),
    index("activity_tag_links_option_idx").on(table.optionId)
  ]
);

export const teams = pgTable(
  "teams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    leaderId: uuid("leader_id").notNull().references(() => userProfiles.id),
    zone: text("zone"),
    municipality: text("municipality"),
    /** Llave de municipio (0022). El texto de al lado se conserva hasta la etapa 8. */
    municipalityId: llaveDeMunicipio(),
    section: text("section"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  }
);

export const teamMembers = pgTable(
  "team_members",
  {
    teamId: uuid("team_id").notNull().references(() => teams.id),
    userId: uuid("user_id").notNull().references(() => userProfiles.id),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.userId], name: "team_members_pk" })
  ]
);

export const electoralRepresentatives = pgTable(
  "electoral_representatives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sectionId: uuid("section_id").notNull().references(() => electoralSections.id),
    /** Una cuenta… (0029: ya no es obligatoria; la regla `electoral_reps_persona_check` pide una de las dos). */
    userId: uuid("user_id").references(() => userProfiles.id),
    /** …o un ciudadano del padrón (D4, 0029). */
    contactId: uuid("contact_id").references(() => contacts.id),
    /** `coordinador`, `representante_general` o `representante_casilla` (regla `electoral_reps_role_check`, 0029). */
    role: text("role").notNull(),
    /** La casilla que cuida un representante de casilla (D5, 0029). */
    casilla: text("casilla"),
    /** Quién lo nombró (0029). Las filas anteriores no lo tienen. */
    assignedByUserId: uuid("assigned_by_user_id").references(() => userProfiles.id),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("electoral_reps_section_user_idx").on(table.sectionId, table.userId),
    uniqueIndex("electoral_reps_section_contact_idx").on(table.sectionId, table.contactId).where(sql`${table.contactId} IS NOT NULL`),
    index("electoral_reps_contact_idx").on(table.contactId).where(sql`${table.contactId} IS NOT NULL`)
  ]
);

export const warehouses = pgTable("warehouses", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  location: text("location"),
  status: text("status").notNull().default("active"),
  /** Llave de municipio (0022). */
  municipalityId: llaveDeMunicipio(),
  /** Quién lo dio de alta (0023). Los anteriores no lo guardaban. */
  createdByUserId: uuid("created_by_user_id").references(() => userProfiles.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const inventoryItems = pgTable("inventory_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  imageUrl: text("image_url"),
  quantity: integer("quantity").notNull().default(0),
  category: text("category").notNull(),
  /** El mínimo (D7, 0030): con las existencias en o por debajo, «Por agotarse». */
  minQuantity: integer("min_quantity"),
  /** Archivado (0030): fuera de la lista, sin borrarse; no acepta movimientos. */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const inventoryTransactions = pgTable(
  "inventory_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id").notNull().references(() => inventoryItems.id),
    /** `in`, `out` o `devolucion` (regla `inventory_transactions_type_check`, 0030). */
    transactionType: text("transaction_type").notNull(),
    quantity: integer("quantity").notNull(),
    assignedToUserId: uuid("assigned_to_user_id").references(() => userProfiles.id),
    performedByUserId: uuid("performed_by_user_id").notNull().references(() => userProfiles.id),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("inventory_transactions_item_idx").on(table.itemId),
    index("inventory_transactions_assigned_to_user_idx").on(table.assignedToUserId),
    index("inventory_transactions_performed_by_user_idx").on(table.performedByUserId),
    index("inventory_transactions_created_at_idx").on(table.createdAt)
  ]
);

export const whatsappAccounts = pgTable(
  "whatsapp_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    label: text("label").notNull(),
    provider: text("provider").notNull().default("baileys"),
    status: text("status").notNull().default("disconnected"),
    municipalityId: uuid("municipality_id").references(() => municipalities.id),
    qrText: text("qr_text"),
    qrUpdatedAt: timestamp("qr_updated_at", { withTimezone: true }),
    connectedPhoneEncrypted: encryptedText("connected_phone_encrypted"),
    connectedPhoneHash: text("connected_phone_hash"),
    dailyLimit: integer("daily_limit").notNull().default(150),
    command: text("command"),
    commandRequestedAt: timestamp("command_requested_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  }
);

export const inboxConversations = pgTable(
  "inbox_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id").references(() => contacts.id),
    channel: text("channel").notNull(),
    externalId: text("external_id").notNull().unique(),
    status: text("status").notNull().default("open"),
    assignedToUserId: uuid("assigned_to_user_id").references(() => userProfiles.id),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Evolución WhatsApp automatizado (0032): cifrado, alcance y pausa de IA.
    accountId: uuid("account_id").references(() => whatsappAccounts.id),
    municipalityId: uuid("municipality_id").references(() => municipalities.id),
    userProfileId: uuid("user_profile_id").references(() => userProfiles.id),
    phoneEncrypted: encryptedText("phone_encrypted"),
    phoneHash: text("phone_hash"),
    aiPaused: boolean("ai_paused").notNull().default(false),
    aiPausedUntil: timestamp("ai_paused_until", { withTimezone: true }),
    unreadCount: integer("unread_count").notNull().default(0)
  },
  (table) => [
    index("inbox_conversations_contact_idx").on(table.contactId),
    index("inbox_conversations_assigned_to_user_idx").on(table.assignedToUserId),
    index("inbox_conversations_phone_hash_idx").on(table.phoneHash).where(sql`${table.phoneHash} IS NOT NULL`),
    index("inbox_conversations_user_profile_idx").on(table.userProfileId).where(sql`${table.userProfileId} IS NOT NULL`),
    index("inbox_conversations_municipality_idx").on(table.municipalityId).where(sql`${table.municipalityId} IS NOT NULL`)
  ]
);

export const inboxMessages = pgTable(
  "inbox_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id").notNull().references(() => inboxConversations.id),
    direction: text("direction").notNull(),
    content: text("content").notNull(),
    status: text("status").notNull().default("sent"),
    sentByUserId: uuid("sent_by_user_id").references(() => userProfiles.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Evolución WhatsApp automatizado (0032): contenido cifrado, multimedia e interpretación IA.
    contentEncrypted: encryptedText("content_encrypted"),
    providerMessageId: text("provider_message_id"),
    messageType: text("message_type").notNull().default("text"),
    mediaFileName: text("media_file_name"),
    aiIntent: text("ai_intent"),
    aiConfidence: doublePrecision("ai_confidence"),
    aiExtractedEncrypted: encryptedText("ai_extracted_encrypted"),
    deliveryStatus: text("delivery_status"),
    errorCode: text("error_code")
  },
  (table) => [
    index("inbox_messages_conversation_idx").on(table.conversationId),
    uniqueIndex("inbox_messages_provider_msg_unique").on(table.providerMessageId).where(sql`${table.providerMessageId} IS NOT NULL`),
    index("inbox_messages_created_at_idx").on(table.conversationId, table.createdAt)
  ]
);

export const whatsappLinkCodes = pgTable(
  "whatsapp_link_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => userProfiles.id),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("whatsapp_link_codes_hash_unique").on(table.codeHash),
    index("whatsapp_link_codes_user_idx").on(table.userId)
  ]
);

export const accountActivationTokens = pgTable(
  "account_activation_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => userProfiles.id),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => userProfiles.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("account_activation_tokens_hash_unique").on(table.tokenHash),
    index("account_activation_tokens_user_idx").on(table.userId)
  ]
);

export const whatsappSessions = pgTable(
  "whatsapp_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id").notNull().references(() => inboxConversations.id),
    actorUserId: uuid("actor_user_id").references(() => userProfiles.id),
    flowType: text("flow_type").notNull(),
    step: text("step").notNull().default("confirmar"),
    draftEncrypted: encryptedText("draft_encrypted").notNull(),
    clientRequestId: uuid("client_request_id").notNull().defaultRandom(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [uniqueIndex("whatsapp_sessions_conversation_unique").on(table.conversationId)]
);

export const whatsappCampaigns = pgTable(
  "whatsapp_campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("difusion"),
    municipalityId: uuid("municipality_id").references(() => municipalities.id),
    messageTemplate: text("message_template").notNull(),
    segmentFilters: jsonb("segment_filters").notNull().default({}),
    status: text("status").notNull().default("borrador"),
    totalTargeted: integer("total_targeted").notNull().default(0),
    totalSent: integer("total_sent").notNull().default(0),
    totalFailed: integer("total_failed").notNull().default(0),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    approvedByUserId: uuid("approved_by_user_id").references(() => userProfiles.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    clientRequestId: uuid("client_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("whatsapp_campaigns_client_request_unique").on(table.clientRequestId).where(sql`${table.clientRequestId} IS NOT NULL`),
    index("whatsapp_campaigns_status_sched_idx").on(table.status, table.scheduledFor),
    index("whatsapp_campaigns_municipality_idx").on(table.municipalityId)
  ]
);

export const whatsappAutomationRules = pgTable(
  "whatsapp_automation_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    municipalityId: uuid("municipality_id").references(() => municipalities.id),
    messageTemplate: text("message_template").notNull(),
    month: smallint("month"),
    day: smallint("day"),
    sendHour: smallint("send_hour").notNull().default(9),
    segmentFilters: jsonb("segment_filters").notNull().default({}),
    enabled: boolean("enabled").notNull().default(false),
    createdByUserId: uuid("created_by_user_id").references(() => userProfiles.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("whatsapp_automation_rules_kind_enabled_idx").on(table.kind, table.enabled)]
);

export const whatsappOutboundQueue = pgTable(
  "whatsapp_outbound_queue",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").references(() => whatsappAccounts.id),
    conversationId: uuid("conversation_id").references(() => inboxConversations.id),
    priority: smallint("priority").notNull().default(3),
    idempotencyKey: text("idempotency_key").notNull(),
    recipientPhoneEncrypted: encryptedText("recipient_phone_encrypted").notNull(),
    recipientPhoneHash: text("recipient_phone_hash").notNull(),
    messageTextEncrypted: encryptedText("message_text_encrypted").notNull(),
    mediaFileName: text("media_file_name"),
    campaignId: uuid("campaign_id").references(() => whatsappCampaigns.id),
    ruleId: uuid("rule_id").references(() => whatsappAutomationRules.id),
    contactId: uuid("contact_id").references(() => contacts.id),
    userProfileId: uuid("user_profile_id").references(() => userProfiles.id),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull().defaultNow(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    providerMessageId: text("provider_message_id"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("whatsapp_outbound_queue_idempotency_unique").on(table.idempotencyKey),
    index("whatsapp_outbound_queue_pending_idx").on(table.status, table.priority, table.scheduledFor),
    index("whatsapp_outbound_queue_campaign_idx").on(table.campaignId).where(sql`${table.campaignId} IS NOT NULL`)
  ]
);

export const whatsappDispatchLog = pgTable(
  "whatsapp_dispatch_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ruleId: uuid("rule_id").references(() => whatsappAutomationRules.id),
    campaignId: uuid("campaign_id").references(() => whatsappCampaigns.id),
    recipientType: text("recipient_type").notNull(),
    recipientId: uuid("recipient_id").notNull(),
    periodKey: text("period_key").notNull(),
    outboundQueueId: uuid("outbound_queue_id").references(() => whatsappOutboundQueue.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("whatsapp_dispatch_log_rule_unique")
      .on(table.ruleId, table.recipientType, table.recipientId, table.periodKey)
      .where(sql`${table.ruleId} IS NOT NULL`),
    uniqueIndex("whatsapp_dispatch_log_campaign_unique")
      .on(table.campaignId, table.recipientType, table.recipientId)
      .where(sql`${table.campaignId} IS NOT NULL`)
  ]
);

// ==========================================
// ELAPP PRIMERA ETAPA (AGOSTO 2026) TABLES
// ==========================================

export const userPromotionsHistory = pgTable("user_promotions_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => userProfiles.id),
  fromAccessType: text("from_access_type").notNull(),
  toAccessType: text("to_access_type").notNull(),
  reason: text("reason"),
  promotedByUserId: uuid("promoted_by_user_id").notNull().references(() => userProfiles.id),
  promotedAt: timestamp("promoted_at", { withTimezone: true }).notNull().defaultNow()
});

export const contactNotes = pgTable(
  "contact_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id),
    authorUserId: uuid("author_user_id").notNull().references(() => userProfiles.id),
    noteText: encryptedText("note_text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("contact_notes_contact_idx").on(table.contactId)]
);

/**
 * Utilidades y apoyos ligados a cada ciudadano (migración 0031): tinacos, calentadores, despensas
 * o cualquier objeto futuro, ya sea importado desde Excel o registrado desde la ficha.
 */
export const contactUtilities = pgTable(
  "contact_utilities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id),
    itemName: text("item_name").notNull(),
    quantity: integer("quantity"),
    folio: text("folio"),
    requestedAt: timestamp("requested_at", { withTimezone: true }),
    totalCost: doublePrecision("total_cost"),
    advanceAmount: doublePrecision("advance_amount"),
    deliveryStatus: text("delivery_status").notNull().default("pendiente"),
    notes: encryptedText("notes"),
    source: text("source").notNull().default("manual"),
    sourceSheet: text("source_sheet"),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    clientRequestId: uuid("client_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index("contact_utilities_contact_idx").on(table.contactId),
    index("contact_utilities_item_idx").on(table.itemName),
    uniqueIndex("contact_utilities_client_request_idx")
      .on(table.clientRequestId)
      .where(sql`${table.clientRequestId} IS NOT NULL`)
  ]
);

export const socialSurveys = pgTable(
  "social_surveys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id),
    colonyPriorityNeed: text("colony_priority_need"),
    colonyPriorityOther: text("colony_priority_other"),
    tonalaValues: text("tonala_values"),
    tonalaValuesOther: text("tonala_values_other"),
    servicesRating: integer("services_rating"),
    servicesRatingWhy: text("services_rating_why"),
    projectExpectations: text("project_expectations"),
    projectExpectationsOther: text("project_expectations_other"),
    participationForm: text("participation_form"),
    participationFormOther: text("participation_form_other"),
    openProposal: text("open_proposal"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("social_surveys_contact_idx").on(table.contactId)]
);

export const socialListening = pgTable(
  "social_listening",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id").references(() => contacts.id),
    categories: jsonb("categories").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    photoUrls: jsonb("photo_urls"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    locationText: text("location_text"),
    status: text("status").notNull().default("pendiente"),
    isFormalGestion: integer("is_formal_gestion").notNull().default(0),
    approvedByUserId: uuid("approved_by_user_id").references(() => userProfiles.id),
    resolutionNotes: text("resolution_notes"),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    /** Llave de municipio (0022): la de quien lo levantó. */
    municipalityId: llaveDeMunicipio(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 0028: la petición que la cola del teléfono reenvía se guarda una sola vez. */
    clientRequestId: uuid("client_request_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    statusChangedByUserId: uuid("status_changed_by_user_id").references(() => userProfiles.id),
    /** 0028, D6: a qué dependencia se turnó la gestión formal, con qué folio y cuándo. */
    gestionDependencia: text("gestion_dependencia"),
    gestionFolio: text("gestion_folio"),
    gestionTurnadaAt: timestamp("gestion_turnada_at", { withTimezone: true })
  },
  (table) => [
    uniqueIndex("social_listening_client_request_idx").on(table.clientRequestId).where(sql`${table.clientRequestId} IS NOT NULL`),
    index("social_listening_contact_idx").on(table.contactId).where(sql`${table.contactId} IS NOT NULL`),
    index("social_listening_ubicacion_idx").on(table.latitude, table.longitude).where(sql`${table.latitude} IS NOT NULL`),
    index("social_listening_status_idx").on(table.status),
    index("social_listening_created_by_idx").on(table.createdByUserId),
    index("social_listening_created_at_idx").on(table.createdAt),
    index("social_listening_photo_urls_idx").using("gin", sql`${table.photoUrls} jsonb_path_ops`)
  ]
);

export const rapidActivityProspects = pgTable(
  "rapid_activity_prospects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    prospectName: text("prospect_name").notNull(),
    organizationOrReference: text("organization_or_reference"),
    profileType: text("profile_type").notNull().default("vecinal"),
    disposition: text("disposition").notNull().default("interesado"),
    dispositionNotes: text("disposition_notes"),
    activityDate: timestamp("activity_date", { withTimezone: true }).notNull().defaultNow(),
    locationText: text("location_text"),
    commitments: text("commitments"),
    privateNotes: text("private_notes"),
    convertedToContactId: uuid("converted_to_contact_id").references(() => contacts.id),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    /** Llave de municipio (0022): la de quien lo registró. */
    municipalityId: llaveDeMunicipio(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    profileOptionId: uuid("profile_option_id").references(() => activityCatalogOptions.id),
    nextStep: text("next_step"),
    nextStepAt: timestamp("next_step_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    convertedAt: timestamp("converted_at", { withTimezone: true }),
    convertedByUserId: uuid("converted_by_user_id").references(() => userProfiles.id),
    // Idempotencia del alta, como en `contacts` y `event_reports`. Migración 0021.
    clientRequestId: uuid("client_request_id")
  },
  (table) => [
    uniqueIndex("rapid_activity_prospects_client_request_idx").on(table.clientRequestId).where(sql`${table.clientRequestId} IS NOT NULL`),
    index("rapid_activity_prospects_profile_idx").on(table.profileOptionId),
    index("rapid_activity_prospects_converted_idx").on(table.convertedToContactId),
    index("rapid_activity_prospects_created_by_idx").on(table.createdByUserId),
    index("rapid_activity_prospects_activity_date_idx").on(table.activityDate)
  ]
);

/**
 * Quién subió cada archivo de `/api/upload`. Decide quién puede pedirlo a `/api/uploads/<nombre>`
 * mientras el registro que lo usará todavía no existe (la vista previa del formulario), y al
 * guardar impide adjuntar como propia la foto de otra persona para ampliar quién la ve. Los
 * archivos subidos antes de la migración 0021 no tienen fila; ver `apps/web/src/lib/archivos.ts`.
 */
export const uploadedFiles = pgTable(
  "uploaded_files",
  {
    fileName: text("file_name").primaryKey(),
    uploadedByUserId: uuid("uploaded_by_user_id").notNull().references(() => userProfiles.id),
    mediaType: text("media_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("uploaded_files_media_type_check", sql`${table.mediaType} IN ('image', 'video')`),
    index("uploaded_files_uploaded_by_idx").on(table.uploadedByUserId)
  ]
);

/**
 * «Reportar un problema» (0027): lo que una persona del panel avisa que falla, no se entiende, se ve mal o
 * podría mejorar, y dónde. Lo revisa administración con alcance sobre quien lo reportó; la persona ve en qué
 * va el suyo. Ver `apps/web/src/lib/problemas.ts` y `problemas-servicio.ts`.
 */
export const problemReports = pgTable(
  "problem_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    createdByUserId: uuid("created_by_user_id").notNull().references(() => userProfiles.id),
    /** La ruta de una pantalla que la persona abre («/equipo») o una función («funcion:sin-senal»). */
    place: text("place").notNull(),
    /** El nombre del lugar como lo vio la persona al reportar. */
    placeLabel: text("place_label").notNull(),
    kind: text("kind").notNull(),
    description: text("description").notNull(),
    photoUrl: text("photo_url"),
    pagePath: text("page_path"),
    errorMessage: text("error_message"),
    /** Navegador, tamaño de pantalla y si había señal: se llena solo. */
    device: jsonb("device"),
    status: text("status").notNull().default("nuevo"),
    resolutionNote: text("resolution_note"),
    statusChangedByUserId: uuid("status_changed_by_user_id").references(() => userProfiles.id),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    clientRequestId: uuid("client_request_id"),
    /** Cuándo vio quien reportó la última respuesta: si el estado cambió después, tiene una nueva. */
    reporterSeenAt: timestamp("reporter_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("problem_reports_kind_check", sql`${table.kind} IN ('falla', 'no_entiendo', 'idea', 'se_ve_mal')`),
    check("problem_reports_status_check", sql`${table.status} IN ('nuevo', 'en_revision', 'resuelto', 'descartado')`),
    check("problem_reports_description_check", sql`char_length(${table.description}) BETWEEN 1 AND 2000`),
    uniqueIndex("problem_reports_client_request_idx").on(table.clientRequestId).where(sql`${table.clientRequestId} IS NOT NULL`),
    index("problem_reports_status_created_idx").on(table.status, table.createdAt),
    index("problem_reports_created_by_idx").on(table.createdByUserId),
    index("problem_reports_photo_url_idx").on(table.photoUrl).where(sql`${table.photoUrl} IS NOT NULL`)
  ]
);
