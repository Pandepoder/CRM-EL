import { resolverMunicipio, sinAcentos } from "./municipios-jalisco";

/**
 * Lógica pura del canal de WhatsApp para Jalisco OS (sin base de datos ni Next.js).
 *
 * La comparten:
 * - el worker de Baileys/Meta (`scripts/whatsapp/worker.ts`);
 * - el cerebro conversacional (`whatsapp-bot-servicio.ts`);
 * - el simulador y la pantalla `/whatsapp`;
 * - las pruebas unitarias.
 */

export const ZONA_JALISCO = "America/Mexico_City";

export type ProveedorWhatsapp = "baileys" | "meta" | "mock";
export type EstadoCuentaWhatsapp = "disconnected" | "qr" | "connecting" | "connected" | "error";

export type IntencionWhatsapp =
  | "crear_ciudadano"
  | "registrar_incidencia"
  | "registrar_peticion"
  | "registrar_utilidad"
  | "consultar_agenda"
  | "invitar_brigadista"
  | "crear_usuario"
  | "auto_registro"
  | "hablar_con_humano"
  | "baja"
  | "saludo"
  | "ayuda"
  | "otro";

export type UrgenciaMensaje = "normal" | "alta" | "emergencia";

export type EntidadesExtraidas = {
  nombre?: string | undefined;
  apellidoPaterno?: string | undefined;
  apellidoMaterno?: string | undefined;
  telefono?: string | undefined;
  correo?: string | undefined;
  domicilio?: string | undefined;
  colonia?: string | undefined;
  municipio?: string | undefined;
  seccion?: number | undefined;
  diaNacimiento?: number | undefined;
  mesNacimiento?: number | undefined;
  anioNacimiento?: number | undefined;
  categoriaIncidencia?: string | undefined;
  categoriaEscucha?: string | undefined;
  titulo?: string | undefined;
  descripcion?: string | undefined;
  articuloApoyo?: string | undefined;
  cantidadApoyo?: number | undefined;
  folioApoyo?: string | undefined;
  rolUsuario?: string | undefined;
};

export type ResultadoInterpretacion = {
  intencion: IntencionWhatsapp;
  confianza: number;
  urgencia: UrgenciaMensaje;
  entidades: EntidadesExtraidas;
  camposFaltantes: string[];
  respuestaSugerida: string;
  fuente: "reglas" | "gemini";
};

export type PreferenciasAlertas = {
  incidenciasPorAceptar: boolean;
  emergencias: boolean;
  solicitudesBrigada: boolean;
  agendaDiaria: boolean;
  stockBajo: boolean;
  problemasReportados: boolean;
  mensajesUrgentes: boolean;
  silencioInicio: number;
  silencioFin: number;
};

export const PREFERENCIAS_ALERTA_POR_OMISION: PreferenciasAlertas = {
  incidenciasPorAceptar: true,
  emergencias: true,
  solicitudesBrigada: true,
  agendaDiaria: true,
  stockBajo: true,
  problemasReportados: true,
  mensajesUrgentes: true,
  silencioInicio: 21,
  silencioFin: 8
};

export function normalizarPreferenciasAlerta(raw: unknown): PreferenciasAlertas {
  if (!raw || typeof raw !== "object") return { ...PREFERENCIAS_ALERTA_POR_OMISION };
  const r = raw as Record<string, unknown>;
  const bool = (k: keyof PreferenciasAlertas, def: boolean) => (typeof r[k] === "boolean" ? r[k] : def);
  const hora = (k: "silencioInicio" | "silencioFin", def: number) => {
    const n = Number(r[k]);
    return Number.isInteger(n) && n >= 0 && n <= 23 ? n : def;
  };
  return {
    incidenciasPorAceptar: bool("incidenciasPorAceptar", true),
    emergencias: bool("emergencias", true),
    solicitudesBrigada: bool("solicitudesBrigada", true),
    agendaDiaria: bool("agendaDiaria", true),
    stockBajo: bool("stockBajo", true),
    problemasReportados: bool("problemasReportados", true),
    mensajesUrgentes: bool("mensajesUrgentes", true),
    silencioInicio: hora("silencioInicio", 21),
    silencioFin: hora("silencioFin", 8)
  };
}

// -----------------------------------------------------------------------------
// Normalización de teléfonos y JIDs de WhatsApp (México +52 / +521)
// -----------------------------------------------------------------------------

/** Extrae solo dígitos de un JID (`5213312345678@s.whatsapp.net`) o teléfono libre. */
export function jidATelefono(jidOTelefono: string | null | undefined): string | null {
  if (!jidOTelefono) return null;
  const sinSufijo = jidOTelefono.split("@")[0]?.split(":")[0] ?? "";
  const digitos = sinSufijo.replace(/\D/g, "");
  if (digitos.length < 10 || digitos.length > 15) return null;
  return digitos;
}

/**
 * Forma canónica para México: 10 dígitos nacionales si empieza con 52/521 (para cruzar con `contacts` y `user_profiles`),
 * o los dígitos internacionales completos si es extranjero.
 */
export function telefonoNacional10(telefono: string | null | undefined): string | null {
  const digitos = jidATelefono(telefono);
  if (!digitos) return null;
  if (digitos.length === 13 && digitos.startsWith("521")) return digitos.slice(3);
  if (digitos.length === 12 && digitos.startsWith("52")) return digitos.slice(2);
  if (digitos.length === 10) return digitos;
  return digitos;
}

/** Variantes que pueden haberse guardado en `contacts.phone_hash` o `user_profiles.phone_hash`. */
export function variantesDeTelefono(telefono: string | null | undefined): string[] {
  const base = telefonoNacional10(telefono);
  if (!base) return [];
  if (base.length === 10) {
    return [base, `52${base}`, `521${base}`];
  }
  return [base];
}

/**
 * JID para Baileys (`52133XXXXXXXX@s.whatsapp.net` para celulares de México, donde WA usa `521`,
 * o `<digitos>@s.whatsapp.net` para números internacionales).
 */
export function telefonoAJidBaileys(telefono: string | null | undefined): string | null {
  const base = telefonoNacional10(telefono);
  if (!base) return null;
  if (base.length === 10) return `521${base}@s.whatsapp.net`;
  return `${base}@s.whatsapp.net`;
}

/** Número internacional sin `+` para Meta Cloud API (`5233XXXXXXXX`). */
export function telefonoParaMeta(telefono: string | null | undefined): string | null {
  const base = telefonoNacional10(telefono);
  if (!base) return null;
  if (base.length === 10) return `52${base}`;
  if (base.length === 13 && base.startsWith("521")) return `52${base.slice(3)}`;
  return base;
}

// -----------------------------------------------------------------------------
// Calendario de Jalisco, cumpleaños (incluye 29 de feb) y horarios silenciosos
// -----------------------------------------------------------------------------

export type FechaJalisco = Readonly<{
  anio: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  claveDia: string;
}>;

export function fechaEnJalisco(instante: Date = new Date()): FechaJalisco {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA_JALISCO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(instante);
  const num = (t: string) => Number(partes.find((p) => p.type === t)?.value ?? "0");
  const anio = num("year");
  const mes = num("month");
  const dia = num("day");
  const horaRaw = num("hour");
  const hora = horaRaw === 24 ? 0 : horaRaw;
  const minuto = num("minute");
  const pad = (n: number) => String(n).padStart(2, "0");
  return { anio, mes, dia, hora, minuto, claveDia: `${anio}-${pad(mes)}-${pad(dia)}` };
}

export function esAnioBisiesto(anio: number): boolean {
  return (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;
}

/**
 * ¿Cumple años hoy en Jalisco?
 * `contacts.birth_date` se guarda en UTC (`Date.UTC(anio ?? 2000, mes - 1, dia)`).
 * Quien nació el 29 de febrero se felicita el 28 de febrero en años no bisiestos.
 */
export function esCumpleanosHoy(birthDate: Date | null | undefined, ahora: Date = new Date()): boolean {
  if (!birthDate || Number.isNaN(birthDate.getTime())) return false;
  const hoy = fechaEnJalisco(ahora);
  const mesNac = birthDate.getUTCMonth() + 1;
  const diaNac = birthDate.getUTCDate();
  if (mesNac === hoy.mes && diaNac === hoy.dia) return true;
  if (mesNac === 2 && diaNac === 29 && !esAnioBisiesto(hoy.anio) && hoy.mes === 2 && hoy.dia === 28) {
    return true;
  }
  return false;
}

/** ¿Está permitido enviar un aviso no urgente a esta hora de Jalisco? */
/**
 * El primer momento, desde `ahora`, fuera del horario de silencio (por omisión de 21:00 a 08:00 en
 * Jalisco). Si `ahora` ya está permitido, lo devuelve tal cual. Sirve para programar envíos masivos:
 * una campaña aprobada de noche sale a las 8 de la mañana.
 */
export function siguienteMomentoPermitido(
  ahora: Date,
  preferencias: Pick<PreferenciasAlertas, "silencioInicio" | "silencioFin"> = PREFERENCIAS_ALERTA_POR_OMISION
): Date {
  let t = ahora;
  // Jalisco no tiene horario de verano y su diferencia con UTC es de horas enteras: basta avanzar
  // de hora en punto en hora en punto.
  for (let i = 0; i < 48 && !estaEnHorarioPermitido(t, preferencias); i++) {
    t = new Date(Math.floor(t.getTime() / 3_600_000) * 3_600_000 + 3_600_000);
  }
  return t;
}

export function estaEnHorarioPermitido(
  ahora: Date,
  preferencias: Pick<PreferenciasAlertas, "silencioInicio" | "silencioFin"> = PREFERENCIAS_ALERTA_POR_OMISION,
  esEmergencia = false
): boolean {
  if (esEmergencia) return true;
  const { hora } = fechaEnJalisco(ahora);
  const inicio = preferencias.silencioInicio;
  const fin = preferencias.silencioFin;
  if (inicio === fin) return true;
  // Ejemplo típico: silencio de 21 a 8 (cruza medianoche)
  if (inicio > fin) {
    return !(hora >= inicio || hora < fin);
  }
  // Silencio en el mismo día (ej. 14 a 16)
  return !(hora >= inicio && hora < fin);
}

/** Reemplaza `{{nombre}}`, `{{municipio}}`, `{{colonia}}`, `{{folio}}`, `{{enlace}}` sin romper si falta alguno. */
export function renderizarPlantilla(
  plantilla: string,
  variables: Readonly<Record<string, string | null | undefined>>
): string {
  return plantilla.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, clave: string) => {
    const val = variables[clave];
    return typeof val === "string" && val.trim().length > 0 ? val.trim() : "";
  }).replace(/[ \t]{2,}/g, " ").trim();
}

// -----------------------------------------------------------------------------
// Nivel 1: Reglas deterministas (0 tokens, siempre disponibles)
// -----------------------------------------------------------------------------

// «cancelar» a secas también es baja (así lo promete el documento), salvo que haya un borrador abierto:
// entonces cancela el borrador (ver procesarMensajeEntranteWhatsapp).
const PALABRAS_BAJA = new Set([
  "baja",
  "darme de baja",
  "alto",
  "stop",
  "no mas",
  "no mas mensajes",
  "ya no quiero mensajes",
  "no quiero mensajes",
  "cancelar",
  "cancelar mensajes",
  "desuscribir",
  "unsubscribe",
  "salir"
]);

export function esComandoBaja(texto: string): boolean {
  return PALABRAS_BAJA.has(sinAcentos(texto).replace(/[!.,?¿¡]/g, "").trim());
}

export function extraerCodigoVinculacion(texto: string): string | null {
  const m = texto.trim().replace(/[.,!?\s]+$/, "").match(/^\/?vincular[\s:-]+([0-9]{6})$/i);
  return m?.[1] ?? null;
}

export function extraerRespuestaConfirmacion(texto: string): "si" | "no" | null {
  const crudo = texto.trim();
  if (["👍", "👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿", "✅"].includes(crudo)) return "si";
  if (["👎", "❌"].includes(crudo)) return "no";
  const limpio = sinAcentos(crudo).replace(/[!.,?¿¡]/g, "").trim();
  if (["si", "confirmar", "confirmo", "guardar", "ok", "dale", "listo", "1", "va", "adelante", "simon", "correcto"].includes(limpio)) {
    return "si";
  }
  if (["no", "cancelar", "cancela", "borrar", "descartar", "2", "nel"].includes(limpio)) {
    return "no";
  }
  return null;
}

export function extraerSlugRegistro(texto: string): string | null {
  const m = texto.trim().replace(/[.,!?\s]+$/, "").match(/^\/?registro[\s:-]+([a-z0-9][a-z0-9._-]{1,79})$/i);
  return m?.[1]?.toLowerCase() ?? null;
}

export function extraerSlugUnirme(texto: string): string | null {
  const m = texto.trim().replace(/[.,!?\s]+$/, "").match(/^\/?unirme[\s:-]+([a-z0-9][a-z0-9._-]{1,79})$/i);
  return m?.[1]?.toLowerCase() ?? null;
}

export function extraerAccionSolicitud(texto: string): { accion: "aprobar" | "rechazar"; prefijoId: string } | null {
  const m = texto.trim().replace(/[.,!?\s]+$/, "").match(/^\/?(aprobar|rechazar)[\s:-]+([a-f0-9-]{6,36})$/i);
  if (!m?.[1] || !m[2]) return null;
  const accion = m[1].toLowerCase() === "aprobar" ? "aprobar" : "rechazar";
  return { accion, prefijoId: m[2].toLowerCase() };
}

/** ¿Quien captura aclaró explícitamente guardar aunque el teléfono ya esté en otra ficha (ej. familia)? */
export function aclaroGuardarRepetido(texto: string): boolean {
  return /\b(aunque se repita|otra persona|confirmar repetido|guardar igual|mismo telefono)\b/i.test(sinAcentos(texto));
}

// -----------------------------------------------------------------------------
// Extracción heurística local (respaldo instantáneo cuando no hay GEMINI_API_KEY)
// -----------------------------------------------------------------------------

const CATEGORIAS_INCIDENCIA_CLAVES: ReadonlyArray<{ clave: string; patrones: RegExp }> = [
  { clave: "emergencia", patrones: /\b(emergencia|incendio|accidente|peligro|choque|derrumbe)\b/i },
  { clave: "fuga_agua", patrones: /\b(fuga|agua|tuberia|drenaje|alcantarilla)\b/i },
  { clave: "bache", patrones: /\b(bache|baches|pavimento|calle rota|hoyo)\b/i },
  { clave: "alumbrado", patrones: /\b(alumbrado|luminaria|lampara|foco|oscuro|sin luz)\b/i },
  { clave: "basura", patrones: /\b(basura|escombro|tiradero|recoleccion)\b/i },
  { clave: "inundacion", patrones: /\b(inundacion|inundado|encharcamiento)\b/i },
  { clave: "seguridad", patrones: /\b(seguridad|robo|asalto|patrulla|vigilancia)\b/i },
  { clave: "lona_danada", patrones: /\b(lona|barda|propaganda)\b/i }
];

const MESES_ES: Record<string, number> = {
  enero: 1, ene: 1, febrero: 2, feb: 2, marzo: 3, mar: 3, abril: 4, abr: 4,
  mayo: 5, may: 5, junio: 6, jun: 6, julio: 7, jul: 7, agosto: 8, ago: 8,
  septiembre: 9, sep: 9, sept: 9, octubre: 10, oct: 10, noviembre: 11, nov: 11,
  diciembre: 12, dic: 12
};

export function detectarCategoriaIncidencia(texto: string): string {
  const norm = sinAcentos(texto);
  for (const c of CATEGORIAS_INCIDENCIA_CLAVES) {
    if (c.patrones.test(norm)) return c.clave;
  }
  return "incidencia";
}

const ALIAS_MUNICIPIOS_FRASES: ReadonlyArray<[RegExp, string]> = [
  [/\btlaquepaque\b/i, "San Pedro Tlaquepaque"],
  [/\btlajomulco\b/i, "Tlajomulco de Zúñiga"],
  [/\bgdl\b/i, "Guadalajara"],
  [/\bvallarta\b/i, "Puerto Vallarta"],
  [/\blagos\b/i, "Lagos de Moreno"],
  [/\btepa\b/i, "Tepatitlán de Morelos"]
];

function detectarMunicipioEnMensaje(texto: string): string | null {
  const directo = resolverMunicipio(texto);
  if (directo) return directo;
  const norm = sinAcentos(texto);
  for (const [patron, nombre] of ALIAS_MUNICIPIOS_FRASES) {
    if (patron.test(norm)) return nombre;
  }
  const trasEn = norm.match(/\ben\s+([a-z\s]{3,40})(?=,|\.|;|$)/);
  if (trasEn?.[1]) {
    const porFragmento = resolverMunicipio(trasEn[1]);
    if (porFragmento) return porFragmento;
  }
  return null;
}

/**
 * Quita de un texto libre lo que identifica a una persona antes de guardarlo en una columna que no va
 * cifrada (título y descripción de una petición o una incidencia, notas de un prospecto): teléfonos en
 * cualquier formato —también con lada entre paréntesis o con +52—, correos y el domicilio que el
 * intérprete haya reconocido. Lo que se ve en una lista no puede traer el teléfono de un vecino.
 */
export function quitarDatosDeContacto(texto: string, entidades?: Pick<EntidadesExtraidas, "domicilio" | "correo"> | null): string {
  let limpio = texto
    .replace(/(?:\+?\s*52[\s.()-]*(?:1[\s.()-]*)?)?(?<!\d)\(?\d(?:[\s.()-]*\d){9}(?!\d)/g, "[teléfono]")
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[correo]");
  const domicilio = entidades?.domicilio?.trim();
  if (domicilio && domicilio.length >= 4) {
    const escapado = domicilio.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    limpio = limpio.replace(new RegExp(escapado, "gi"), "[domicilio]");
  }
  return limpio.replace(/\s{2,}/g, " ").trim();
}

export function extraerEntidadesBasicas(texto: string): EntidadesExtraidas {
  const entidades: EntidadesExtraidas = {};
  const norm = sinAcentos(texto);

  // Teléfono mexicano de 10 dígitos en cualquier formato (3312345678, 33 12 34 56 78, +52 33-1234-5678)
  const telCandidatos = texto.matchAll(/(?:\+?52\s*1?\s*)?(?<!\d)(\d(?:[\s.-]?\d){9})(?!\d)/g);
  for (const m of telCandidatos) {
    const bruto = m[1] ?? "";
    // Evitar tomar fechas o números con diagonal
    if (bruto.includes("/")) continue;
    const digitos = bruto.replace(/\D/g, "");
    if (digitos.length === 10) {
      entidades.telefono = digitos;
      break;
    }
  }

  // Correo
  const emailMatch = texto.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch?.[0]) entidades.correo = emailMatch[0].toLowerCase();

  // Sección electoral ("sección 2410" o "sec 2410")
  const secMatch = norm.match(/\b(?:seccion|sec\.?)\s*#?\s*(\d{1,5})\b/);
  if (secMatch?.[1]) {
    const n = Number(secMatch[1]);
    if (Number.isInteger(n) && n > 0) entidades.seccion = n;
  }

  // Cumpleaños: evitar falsos positivos en calles como "Calle 5 de Mayo" o "Av. 16 de Septiembre"
  const cumpleConPista = norm.match(/\b(?:cumpleanos|cumple|nacio|nacimiento|fn)\s*(?:el|:)?\s*(\d{1,2})\s+de\s+([a-z]+)(?:\s+de\s+(\d{4}))?\b/);
  const cumpleSinPista = cumpleConPista
    ? null
    : norm.match(/(?<!(?:calle|av\.?|avenida|blvd\.?|privada|andador|col\.?|colonia|fracc\.?|esquina|esq\.?)\s+)\b(\d{1,2})\s+de\s+([a-z]+)(?:\s+de\s+(\d{4}))?\b/);
  const cumpleTexto = cumpleConPista ?? cumpleSinPista;

  if (cumpleTexto?.[1] && cumpleTexto[2] && MESES_ES[cumpleTexto[2]]) {
    const d = Number(cumpleTexto[1]);
    const m = MESES_ES[cumpleTexto[2]]!;
    if (d >= 1 && d <= 31) {
      entidades.diaNacimiento = d;
      entidades.mesNacimiento = m;
      if (cumpleTexto[3]) {
        const a = Number(cumpleTexto[3]);
        if (a >= 1900 && a <= new Date().getFullYear()) entidades.anioNacimiento = a;
      }
    }
  } else {
    const cumpleNum = texto.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
    if (cumpleNum?.[1] && cumpleNum[2]) {
      const d = Number(cumpleNum[1]);
      const m = Number(cumpleNum[2]);
      if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
        entidades.diaNacimiento = d;
        entidades.mesNacimiento = m;
        if (cumpleNum[3]) {
          const a = Number(cumpleNum[3]);
          if (a >= 1900 && a <= new Date().getFullYear()) entidades.anioNacimiento = a;
        }
      }
    }
  }

  // Municipio de Jalisco (nombre oficial o alias coloquial dentro de una frase)
  const muni = detectarMunicipioEnMensaje(texto);
  if (muni) entidades.municipio = muni;

  // Colonia ("col. Centro", "colonia Encino", "fracc. Loma Dorada") — ojo: `\b` al final de palabras de corte
  const colMatch = texto.match(
    /\b(?:colonia|col\.?|fracc\.?|fraccionamiento)\s+([A-Za-zÁÉÍÓÚÑáéíóúñ0-9\s.-]{2,50}?)(?=,|;|\s+\b(?:en|tel|cel|telefono|seccion|sec|cumple|cumpleanos|quiere|pide|solicita|folio)\b|$)/i
  );
  if (colMatch?.[1]) entidades.colonia = colMatch[1].replace(/\.+$/, "").trim();

  // Domicilio ("calle Hidalgo 45", "calle 5 de mayo 120", "av. Juarez 120")
  const domMatch = texto.match(
    /\b((?:calle|av\.?|avenida|blvd\.?|andador|privada|prolongacion|prol\.?)\s+[A-Za-zÁÉÍÓÚÑáéíóúñ0-9\s#.-]{3,70}?)(?=,|;|\s+\b(?:col\.?|colonia|fracc\.?|fraccionamiento|tel|cel|telefono|seccion|sec|cumple|quiere|pide)\b|$)/i
  );
  if (domMatch?.[1]) entidades.domicilio = domMatch[1].replace(/\.+$/, "").trim();

  // Apoyo / utilidad con cantidad opcional ("quiere 2 tinacos", "pide un calentador solar") y folio
  const apoyoMatch = norm.match(
    /\b(?:(\d{1,3})\s+)?(tinacos?|calentadores?\s+solares?|calentadores?|despensas?|lonas?|sillas?\s+de\s+ruedas|bastones?|muletas|lentes|mochilas?|utiles|pintura|cemento)\b/i
  );
  if (apoyoMatch?.[2]) {
    const bruto = apoyoMatch[2].trim();
    const singular =
      bruto.endsWith("es") && !["lentes", "utiles"].includes(bruto) && !bruto.endsWith("solares")
        ? bruto.slice(0, -2)
        : bruto === "calentadores solares"
          ? "calentador solar"
          : bruto.endsWith("s") && !["muletas", "lentes", "utiles", "silla de ruedas"].includes(bruto)
            ? bruto.slice(0, -1)
            : bruto;
    entidades.articuloApoyo = singular.charAt(0).toUpperCase() + singular.slice(1);
    const cant = apoyoMatch[1] ? Number(apoyoMatch[1]) : 1;
    entidades.cantidadApoyo = Number.isInteger(cant) && cant > 0 ? cant : 1;
  }

  const folioMatch = texto.match(/\bfolio\s*[:#-]?\s*([A-Za-z0-9-]{2,40})\b/i);
  if (folioMatch?.[1]) entidades.folioApoyo = folioMatch[1].toUpperCase();

  // Rol para crear cuenta interna
  if (/\bcapturista\b/.test(norm)) entidades.rolUsuario = "capturist";
  else if (/\blider\b|\bcoordinador\b/.test(norm)) entidades.rolUsuario = "territorial_coordinator";
  else if (/\bdireccion\b|\bdirector\b/.test(norm)) entidades.rolUsuario = "direction";
  else if (/\bbrigadista\b/.test(norm)) entidades.rolUsuario = "visit_responsible";

  return entidades;
}

/** Intenta sacar el nombre tras un comando (`/alta Juan Pérez, ...`, `Registrar a María López...` o `visité a María López ...`). */
function extraerNombreDeTexto(texto: string): { nombre?: string; apellidoPaterno?: string; apellidoMaterno?: string } {
  const sinCmd = texto
    .replace(
      /^\/?(?:alta|registrar|nuevo ciudadano|nueva ciudadana|nuevo contacto|agregar ciudadano|agrega|anota|ciudadano|contacto|crear-usuario|crear usuario|nueva cuenta|alta usuario|usuario|apoyo|utilidad)\s*[:,-]?\s*/i,
      ""
    )
    .replace(/^(?:a|al|de|del|para|con|dona|doña|don|sr\.?|sra\.?)\s+/i, "")
    .trim();

  const frase = sinCmd.match(
    /(?:^|(?:visite a|registre a|registrar a|alta de|anote a|fui con|hable con|para|se llama|nombre:?)\s+)(?:(?:dona|doña|don|sr\.?|sra\.?)\s+)?([A-Za-zÁÉÍÓÚÑáéíóúñ]+(?:\s+[A-Za-zÁÉÍÓÚÑáéíóúñ]+){0,3})/i
  );
  const segmento = (frase?.[1] ?? sinCmd.split(/[,;\n]/)[0] ?? "").trim();
  const antesDeCorte = segmento.split(
    /\s+\b(?:tel|cel|telefono|correo|email|vive|en|calle|av|avenida|col|colonia|fracc|seccion|sec|cumple|quiere|pide|solicita|capturista|brigadista|lider|coordinador|direccion)\b|\s+\d/i
  )[0] ?? segmento;

  const palabras = antesDeCorte
    .trim()
    .split(/\s+/)
    .filter((p) => p.length >= 2 && !/^(a|al|en|de|la|el|tel|cel|col|calle|con|por|un|una|su|\d+)$/i.test(sinAcentos(p)))
    .slice(0, 4);

  if (palabras.length === 0) return {};
  if (palabras.length === 1) return { nombre: palabras[0]! };
  if (palabras.length === 2) return { nombre: palabras[0]!, apellidoPaterno: palabras[1]! };
  return {
    nombre: palabras.slice(0, palabras.length - 2).join(" "),
    apellidoPaterno: palabras[palabras.length - 2]!,
    apellidoMaterno: palabras[palabras.length - 1]!
  };
}

/** Intérprete determinista en español cotidiano (0 tokens, respaldo completo si no hay API de IA). */
export function interpretarConReglas(texto: string, esEquipo: boolean): ResultadoInterpretacion {
  const limpio = texto.trim();
  const norm = sinAcentos(limpio);
  const entidades = extraerEntidadesBasicas(limpio);

  if (esComandoBaja(limpio)) {
    return {
      intencion: "baja",
      confianza: 1,
      urgencia: "normal",
      entidades: {},
      camposFaltantes: [],
      respuestaSugerida: "Listo, ya te dimos de baja de los avisos automáticos.",
      fuente: "reglas"
    };
  }

  if (/^\/?(ayuda|help|menu|comandos|\?)$/.test(norm)) {
    return {
      intencion: "ayuda",
      confianza: 1,
      urgencia: "normal",
      entidades: {},
      camposFaltantes: [],
      respuestaSugerida: "",
      fuente: "reglas"
    };
  }

  if (esEquipo) {
    if (/^\/?(agenda|mi agenda|mis tareas|pendientes|que tengo hoy|recordatorios)\b/.test(norm)) {
      return {
        intencion: "consultar_agenda",
        confianza: 0.95,
        urgencia: "normal",
        entidades: {},
        camposFaltantes: [],
        respuestaSugerida: "Consultando tu agenda...",
        fuente: "reglas"
      };
    }

    if (/^\/?(invitar|invita|enlace brigada|link brigada|sumar brigadista)\b/.test(norm)) {
      return {
        intencion: "invitar_brigadista",
        confianza: 0.95,
        urgencia: "normal",
        entidades: {},
        camposFaltantes: [],
        respuestaSugerida: "Generando tu invitación de brigada...",
        fuente: "reglas"
      };
    }

    if (/^\/?(crear-usuario|crear usuario|nueva cuenta|alta usuario)\b/.test(norm)) {
      const partesNombre = extraerNombreDeTexto(limpio);
      const e: EntidadesExtraidas = { ...entidades, ...partesNombre };
      const faltantes: string[] = [];
      if (!e.nombre) faltantes.push("nombre");
      if (!e.correo) faltantes.push("correo");
      return {
        intencion: "crear_usuario",
        confianza: 0.92,
        urgencia: "normal",
        entidades: e,
        camposFaltantes: faltantes,
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }

    if (
      /^\/?(alta|registrar|nuevo ciudadano|nueva ciudadana|nuevo contacto|agregar ciudadano|agrega a|anota a|ciudadano|contacto)\b/.test(norm) ||
      (/\b(visite a|registre a|dar de alta|anotar a|fui con|hable con)\b/.test(norm) && Boolean(entidades.telefono || entidades.municipio || entidades.colonia))
    ) {
      const partesNombre = extraerNombreDeTexto(limpio);
      const e: EntidadesExtraidas = { ...entidades, ...partesNombre };
      const faltantes: string[] = [];
      if (!e.nombre) faltantes.push("nombre");
      return {
        intencion: "crear_ciudadano",
        confianza: 0.88,
        urgencia: "normal",
        entidades: e,
        camposFaltantes: faltantes,
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }

    if (/^\/?(incidencia|reporte|bache|fuga|alumbrado|emergencia)\b/.test(norm) || /\b(hay un bache|hay una fuga|luminaria apagada|sin alumbrado|emergencia)\b/.test(norm)) {
      const cat = detectarCategoriaIncidencia(limpio);
      const desc = limpio.replace(/^\/?(incidencia|reporte)\s*[:,-]?\s*/i, "").trim();
      const urgencia: UrgenciaMensaje = cat === "emergencia" ? "emergencia" : /\burgente\b/.test(norm) ? "alta" : "normal";
      return {
        intencion: "registrar_incidencia",
        confianza: 0.9,
        urgencia,
        entidades: { ...entidades, categoriaIncidencia: cat, descripcion: desc, titulo: desc.slice(0, 90) },
        camposFaltantes: desc.length < 4 ? ["descripcion"] : [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }

    if (/^\/?(peticion|escucha|gestion|propuesta)\b/.test(norm)) {
      const desc = limpio.replace(/^\/?(peticion|escucha|gestion|propuesta)\s*[:,-]?\s*/i, "").trim();
      return {
        intencion: "registrar_peticion",
        confianza: 0.9,
        urgencia: "normal",
        entidades: { ...entidades, categoriaEscucha: /\bgestion\b/.test(norm) ? "gestion" : "problematica", descripcion: desc, titulo: desc.slice(0, 90) },
        camposFaltantes: desc.length < 4 ? ["descripcion"] : [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }

    if (/^\/?(apoyo|utilidad)\b/.test(norm) || (entidades.articuloApoyo && entidades.telefono)) {
      return {
        intencion: "registrar_utilidad",
        confianza: 0.85,
        urgencia: "normal",
        entidades,
        camposFaltantes: !entidades.articuloApoyo ? ["articuloApoyo"] : [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }

    if (/^(hola|buenos dias|buenas tardes|buenas noches|que tal|buen dia)[!.,?\s]*$/.test(norm)) {
      return {
        intencion: "saludo",
        confianza: 0.95,
        urgencia: "normal",
        entidades: {},
        camposFaltantes: [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }
  } else {
    // Carril ciudadano: primero intenciones concretas para que «Hola, hay una fuga…» no se pierda como saludo.
    if (/^(4|humano|asesor|coordinador)\b/.test(norm) || /\b(hablar con alguien|hablar con una persona|con un coordinador|con un asesor)\b/.test(norm)) {
      return {
        intencion: "hablar_con_humano",
        confianza: 0.95,
        urgencia: "alta",
        entidades,
        camposFaltantes: [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }
    if (/^(1|registrarme|registro)\b/.test(norm) || /\b(quiero registrarme|me quiero registrar|registrarme)\b/.test(norm)) {
      return {
        intencion: "auto_registro",
        confianza: 0.92,
        urgencia: "normal",
        entidades,
        camposFaltantes: [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }
    if (/^(3|reportar|bache|fuga|alumbrado|emergencia)\b/.test(norm) || /\b(bache|fuga|luminaria|alumbrado|basura|inundacion|emergencia)\b/.test(norm)) {
      const cat = detectarCategoriaIncidencia(limpio);
      const urgencia: UrgenciaMensaje = cat === "emergencia" ? "emergencia" : /\burgente\b/.test(norm) ? "alta" : "normal";
      return {
        intencion: "registrar_incidencia",
        confianza: 0.85,
        urgencia,
        entidades: { ...entidades, categoriaIncidencia: cat, descripcion: limpio, titulo: limpio.slice(0, 90) },
        camposFaltantes: limpio.length < 8 ? ["descripcion"] : [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }
    if (/^(2|peticion)\b/.test(norm) || /\b(quiero pedir|necesito apoyo|hacer una peticion|solicitar apoyo)\b/.test(norm) || Boolean(entidades.articuloApoyo)) {
      return {
        intencion: "registrar_peticion",
        confianza: 0.84,
        urgencia: "normal",
        entidades: { ...entidades, categoriaEscucha: "problematica", descripcion: limpio, titulo: limpio.slice(0, 90) },
        camposFaltantes: limpio.length < 8 ? ["descripcion"] : [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }
    if (/^(hola|buenos dias|buenas tardes|buenas noches|que tal|buen dia)\b/.test(norm)) {
      return {
        intencion: "saludo",
        confianza: 0.95,
        urgencia: "normal",
        entidades,
        camposFaltantes: [],
        respuestaSugerida: "",
        fuente: "reglas"
      };
    }
  }

  return {
    intencion: "otro",
    confianza: 0.4,
    urgencia: /\b(emergencia|urgente)\b/.test(norm) ? "alta" : "normal",
    entidades,
    camposFaltantes: [],
    respuestaSugerida: "",
    fuente: "reglas"
  };
}

// -----------------------------------------------------------------------------
// Mensajes y tarjetas de confirmación en español cotidiano
// -----------------------------------------------------------------------------

export function textoAyudaEquipo(esAdmin: boolean): string {
  const lineas = [
    "*Asistente Jalisco OS* — puedes escribir natural, mandar nota de voz, foto o ubicación:",
    "• *Registrar ciudadano:* \"Alta María Pérez, tel 3312345678, col. Centro, Tonalá, cumple 14 de mayo, quiere tinaco\"",
    "• *Reportar incidencia:* \"Incidencia fuga de agua en Calle Juárez 40, Tonalá\" (puedes adjuntar foto o GPS)",
    "• *Anotar petición:* \"Petición piden poda de árbol en el parque de Loma Dorada\"",
    "• *Ver tu agenda:* escribe `/agenda`",
    "• *Invitar a tu brigada:* escribe `/invitar`"
  ];
  if (esAdmin) {
    lineas.push("• *Crear cuenta de usuario:* \"/crear-usuario Laura Gómez, laura@correo.com, capturista, Tonalá\"");
  }
  lineas.push("", "Antes de guardar siempre te mostraré el resumen para confirmar con *SI* o cancelar con *NO*.");
  return lineas.join("\n");
}

export function textoBienvenidaCiudadano(): string {
  return [
    "¡Hola! Gracias por escribir a *Jalisco OS*.",
    "Dime cómo te ayudo o responde con un número:",
    "1️⃣ Registrarme y recibir avisos",
    "2️⃣ Hacer una petición o solicitud de apoyo",
    "3️⃣ Reportar un problema en tu calle (bache, fuga, alumbrado)",
    "4️⃣ Hablar con una persona del equipo",
    "",
    "_(Si en algún momento ya no deseas recibir avisos, responde *BAJA*.)_"
  ].join("\n");
}

export const REGLAS_POR_OMISION = [
  {
    kind: "cumpleanos",
    name: "Felicitación automática de cumpleaños",
    messageTemplate: "¡Feliz cumpleaños, {{nombre}}! 🎉 Desde Jalisco OS te mandamos un fuerte abrazo y nuestros mejores deseos en tu día. (Responde BAJA si prefieres no recibir estos mensajes.)",
    month: null,
    day: null,
    sendHour: 9,
    enabled: false
  },
  {
    kind: "fecha_conmemorativa",
    name: "Día de las Madres (10 de mayo)",
    messageTemplate: "¡Feliz Día de las Madres, {{nombre}}! 💐 Reconocemos tu fuerza y cariño todos los días. Un abrazo desde Jalisco OS.",
    month: 5,
    day: 10,
    sendHour: 9,
    enabled: false
  },
  {
    kind: "fecha_conmemorativa",
    name: "Navidad (24 de diciembre)",
    messageTemplate: "¡Feliz Navidad, {{nombre}}! 🎄 Que disfrutes estas fiestas con salud y paz junto a tu familia. Un abrazo desde Jalisco OS.",
    month: 12,
    day: 24,
    sendHour: 10,
    enabled: false
  },
  {
    kind: "fecha_conmemorativa",
    name: "Año Nuevo (1 de enero)",
    messageTemplate: "¡Feliz Año Nuevo, {{nombre}}! ✨ Te deseamos un año lleno de salud, trabajo y bienestar para ti y tu familia.",
    month: 1,
    day: 1,
    sendHour: 10,
    enabled: false
  },
  {
    kind: "agenda_diaria",
    name: "Recordatorio matutino de Agenda al equipo",
    messageTemplate: "Buenos días, {{nombre}}. Tienes {{resumen}} en tu Agenda de Jalisco OS. Revísala en {{enlace}}",
    month: null,
    day: null,
    sendHour: 8,
    enabled: true
  },
  {
    kind: "stock_bajo",
    name: "Alerta de artículos por agotarse en Logística",
    messageTemplate: "Aviso de Logística ({{municipio}}): {{resumen}}. Revísalo en {{enlace}}",
    month: null,
    day: null,
    sendHour: 9,
    enabled: true
  }
] as const;
