/**
 * Los nombres en claro de lo que queda en `audit_logs`, y los grupos del filtro de la pantalla de
 * auditoría. Sin dependencias: lo usa también `tests/unit/auditoria-acciones.test.ts`, que falla si el
 * código escribe una acción que aquí no tiene nombre.
 */

/** El nombre en claro de cada acción, para la pantalla. Lo que no esté aquí sale con su clave. */
export const ACCIONES: Record<string, string> = {
  "user.create": "Alta de cuenta",
  "user.approve": "Solicitud aceptada",
  "user.reject": "Solicitud rechazada",
  "user.role_change": "Cambio de rol",
  "user.access_type_change": "Cambio de categoría",
  "user.activate": "Cuenta reactivada",
  "user.deactivate": "Cuenta dada de baja",
  "user.password_reset": "Contraseña restablecida",
  "user.sessions_closed": "Sesiones cerradas",
  "user.rename": "Cambio de nombre",
  "user.municipality_change": "Cambio de municipio",
  "user.daily_goal_set": "Meta del día fijada",
  "user.delete": "Cuenta eliminada",
  "admin.master_named": "Administrador maestro nombrado",
  "admin.master_replaced": "Administrador maestro reemplazado",
  "admin.console_rescue": "Rescate desde la consola",
  "municipality.assign": "Municipio asignado",
  "master.view": "Consulta del maestro",
  "contacts.export": "Exportación del padrón",
  "contacts.deactivate": "Ciudadano dado de baja",
  "contacts.register": "Alta de ciudadano",
  "contacts.update": "Datos de ciudadano corregidos",
  "contacts.import": "Ciudadanos importados desde Excel",
  "contacts.import_review": "Excel revisado antes de importar",
  "contacts.locate": "Domicilio de un ciudadano buscado en el mapa",
  "contacts.utility_create": "Utilidad o apoyo registrado a un ciudadano",
  "contacts.utility_update": "Utilidad o apoyo de un ciudadano actualizado",
  "incidents.archive_resolved": "Incidencia archivada",
  "territory.contact_linked": "Domicilio vinculado",
  "assignments.responsible_assigned": "Responsable asignado",
  "visits.scheduled": "Visita agendada",
  "visits.completed": "Visita cerrada",
  "prospect.convert": "Prospecto convertido en ciudadano",
  "agenda.task.create": "Actividad registrada",
  "agenda.task.update": "Actividad editada",
  "agenda.task.start": "Actividad iniciada",
  "agenda.task.complete": "Actividad cerrada",
  "agenda.task.cancel": "Actividad cancelada",
  "agenda.task.reschedule": "Actividad reprogramada",
  "agenda.task.archive": "Actividad archivada",
  "agenda.task.restore": "Actividad restaurada",
  "agenda.catalog.create": "Opción de catálogo creada",
  "agenda.catalog.update": "Opción de catálogo editada",
  "agenda.catalog.archive": "Opción de catálogo archivada",
  "agenda.catalog.restore": "Opción de catálogo restaurada",
  "agenda.catalog.merge": "Opciones de catálogo fusionadas",
  // Plan de auditoría de menús, fase 3 (Escucha Social).
  "social.status_change": "Cambio de estado de una petición",
  "social.turn": "Petición turnada a una dependencia",
  "social.unturn": "Turno de una petición quitado",
  // Plan de auditoría de menús, fase 4 (Estructura Electoral).
  "electoral.assign": "Nombramiento en una sección electoral",
  "electoral.change": "Cambio de rol o casilla de un nombramiento",
  "electoral.remove": "Nombramiento quitado de una sección",
  // Plan de auditoría de menús, fase 5 (Logística).
  "inventory.edit": "Artículo de logística editado",
  "inventory.archive": "Artículo de logística archivado",
  "inventory.restore": "Artículo de logística devuelto a la lista",
  // Automatización de WhatsApp.
  "whatsapp.account_command": "Acción sobre la conexión de WhatsApp",
  "whatsapp.account_link": "WhatsApp vinculado a una cuenta",
  "whatsapp.account_unlink": "WhatsApp desvinculado de una cuenta",
  "whatsapp.message_send": "Mensaje de WhatsApp enviado",
  "whatsapp.campaign_create": "Campaña de WhatsApp creada",
  "whatsapp.campaign_approve": "Campaña de WhatsApp aprobada para envío",
  "whatsapp.campaign_pause": "Campaña de WhatsApp pausada o cancelada",
  "whatsapp.campaign_update": "Campaña de WhatsApp corregida (nombre o mensaje)",
  "whatsapp.rule_create": "Regla automática de WhatsApp creada",
  "whatsapp.rule_update": "Regla automática de WhatsApp actualizada",
  "whatsapp.opt_out": "Ciudadano dio de baja mensajes de WhatsApp",
  "whatsapp.opt_in": "Ciudadano volvió a aceptar mensajes de WhatsApp",
  "whatsapp.bot_contact_create": "Ciudadano registrado vía WhatsApp",
  "whatsapp.bot_user_approve": "Solicitud de brigada aprobada vía WhatsApp",
  "whatsapp.account_activate": "Cuenta activada desde enlace de WhatsApp",
  "whatsapp.simulation": "Mensaje de prueba en el simulador de WhatsApp",
  "whatsapp.link_attempt_blocked": "Intentos de vinculación de WhatsApp bloqueados"
};

/** Grupos del filtro de la pantalla: prefijos de acción. */
export const GRUPOS_DE_ACCIONES = [
  { clave: "cuentas", etiqueta: "Cuentas y privilegios", prefijos: ["user.", "admin."] },
  { clave: "municipios", etiqueta: "Municipios", prefijos: ["municipality.", "user.municipality_change"] },
  { clave: "consultas", etiqueta: "Consultas del maestro", prefijos: ["master.view"] },
  { clave: "exportaciones", etiqueta: "Exportaciones", prefijos: ["contacts.export"] },
  { clave: "padron", etiqueta: "Ciudadanos", prefijos: ["contacts."] },
  { clave: "incidencias", etiqueta: "Incidencias y agenda", prefijos: ["incidents.", "agenda."] },
  { clave: "escucha", etiqueta: "Escucha Social", prefijos: ["social."] },
  { clave: "estructura", etiqueta: "Estructura Electoral", prefijos: ["electoral."] },
  { clave: "logistica", etiqueta: "Logística", prefijos: ["inventory."] },
  { clave: "whatsapp", etiqueta: "WhatsApp y alertas", prefijos: ["whatsapp."] }
] as const;
