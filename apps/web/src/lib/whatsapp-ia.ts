import { GoogleGenAI } from "@google/genai";
import { z } from "zod";

import { MUNICIPIOS_JALISCO, resolverMunicipio } from "./municipios-jalisco";
import {
  interpretarConReglas,
  type ResultadoInterpretacion,
  type EntidadesExtraidas
} from "./whatsapp-dominio";

/**
 * Intérprete multimodal de mensajes de WhatsApp (texto, notas de voz e imágenes).
 *
 * - Usa la SDK actual `@google/genai` con la API de Interactions (`ai.interactions.create`),
 *   el modelo actual `gemini-4-hydrogen` (configurable en `GEMINI_MODEL`) y `store: false`
 *   para no retener mensajes ciudadanos en el historial remoto.
 * - Si no hay `GEMINI_API_KEY`, si se alcanza la cuota diaria (`AI_DAILY_MAX_CALLS`) o si la
 *   API externa falla, cae de forma transparente al intérprete determinista (`interpretarConReglas`)
 *   para que el bot nunca deje de contestar.
 */

const esquemaEntidades = z.object({
  nombre: z.string().trim().max(120).nullish(),
  apellidoPaterno: z.string().trim().max(120).nullish(),
  apellidoMaterno: z.string().trim().max(120).nullish(),
  telefono: z.string().trim().max(25).nullish(),
  correo: z.string().trim().max(160).nullish(),
  domicilio: z.string().trim().max(300).nullish(),
  colonia: z.string().trim().max(150).nullish(),
  municipio: z.string().trim().max(100).nullish(),
  seccion: z.number().int().positive().nullish(),
  diaNacimiento: z.number().int().min(1).max(31).nullish(),
  mesNacimiento: z.number().int().min(1).max(12).nullish(),
  anioNacimiento: z.number().int().min(1900).max(2100).nullish(),
  categoriaIncidencia: z
    .enum(["emergencia", "incidencia", "bache", "alumbrado", "fuga_agua", "inundacion", "basura", "seguridad", "lona_danada", "servicios", "otro"])
    .nullish(),
  categoriaEscucha: z.enum(["propuesta", "problematica", "compromiso", "seguimiento", "gestion"]).nullish(),
  titulo: z.string().trim().max(150).nullish(),
  descripcion: z.string().trim().max(2000).nullish(),
  articuloApoyo: z.string().trim().max(120).nullish(),
  cantidadApoyo: z.number().int().positive().max(1000).nullish(),
  folioApoyo: z.string().trim().max(60).nullish(),
  rolUsuario: z.enum(["admin", "direction", "territorial_coordinator", "capturist", "visit_responsible"]).nullish()
});

const esquemaRespuestaIA = z.object({
  intencion: z.enum([
    "crear_ciudadano",
    "registrar_incidencia",
    "registrar_peticion",
    "registrar_utilidad",
    "consultar_agenda",
    "invitar_brigadista",
    "crear_usuario",
    "auto_registro",
    "hablar_con_humano",
    "baja",
    "saludo",
    "ayuda",
    "otro"
  ]),
  confianza: z.number().min(0).max(1),
  urgencia: z.enum(["normal", "alta", "emergencia"]),
  transcripcion: z.string().max(2000).nullish(),
  entidades: esquemaEntidades.default({}),
  camposFaltantes: z.array(z.string()).max(10).default([]),
  respuestaSugerida: z.string().max(1000).default("")
});

const JSON_SCHEMA_SALIDA = {
  type: "object",
  properties: {
    intencion: {
      type: "string",
      enum: [
        "crear_ciudadano",
        "registrar_incidencia",
        "registrar_peticion",
        "registrar_utilidad",
        "consultar_agenda",
        "invitar_brigadista",
        "crear_usuario",
        "auto_registro",
        "hablar_con_humano",
        "baja",
        "saludo",
        "ayuda",
        "otro"
      ]
    },
    confianza: { type: "number" },
    urgencia: { type: "string", enum: ["normal", "alta", "emergencia"] },
    transcripcion: { type: "string" },
    entidades: {
      type: "object",
      properties: {
        nombre: { type: "string" },
        apellidoPaterno: { type: "string" },
        apellidoMaterno: { type: "string" },
        telefono: { type: "string" },
        correo: { type: "string" },
        domicilio: { type: "string" },
        colonia: { type: "string" },
        municipio: { type: "string" },
        seccion: { type: "integer" },
        diaNacimiento: { type: "integer" },
        mesNacimiento: { type: "integer" },
        anioNacimiento: { type: "integer" },
        categoriaIncidencia: { type: "string" },
        categoriaEscucha: { type: "string" },
        titulo: { type: "string" },
        descripcion: { type: "string" },
        articuloApoyo: { type: "string" },
        cantidadApoyo: { type: "integer" },
        folioApoyo: { type: "string" },
        rolUsuario: { type: "string" }
      }
    },
    camposFaltantes: { type: "array", items: { type: "string" } },
    respuestaSugerida: { type: "string" }
  },
  required: ["intencion", "confianza", "urgencia", "entidades", "camposFaltantes", "respuestaSugerida"]
};

// Control de presupuesto diario en memoria del proceso.
let cuotaDia = "";
let llamadasHoy = 0;

function permitirLlamadaIA(): boolean {
  const hoy = new Date().toISOString().slice(0, 10);
  if (cuotaDia !== hoy) {
    cuotaDia = hoy;
    llamadasHoy = 0;
  }
  const tope = Number(process.env.AI_DAILY_MAX_CALLS || "3000");
  if (llamadasHoy >= tope) return false;
  llamadasHoy += 1;
  return true;
}

export type EntradaInterpretacion = {
  texto: string;
  esEquipo: boolean;
  municipioPorDefecto?: string | null | undefined;
  mediaBase64?: string | undefined;
  mediaMimeType?: string | undefined;
};

export type ResultadoConTranscripcion = ResultadoInterpretacion & {
  transcripcion?: string | undefined;
};

function limpiarEntidades(raw: z.infer<typeof esquemaEntidades>, municipioPorDefecto?: string | null): EntidadesExtraidas {
  const out: EntidadesExtraidas = {};
  const str = (v: string | null | undefined) => (v && v.trim() ? v.trim() : undefined);
  if (str(raw.nombre)) out.nombre = str(raw.nombre);
  if (str(raw.apellidoPaterno)) out.apellidoPaterno = str(raw.apellidoPaterno);
  if (str(raw.apellidoMaterno)) out.apellidoMaterno = str(raw.apellidoMaterno);
  if (str(raw.telefono)) {
    const d = raw.telefono!.replace(/\D/g, "");
    if (d.length >= 10) out.telefono = d.length === 13 && d.startsWith("521") ? d.slice(3) : d.length === 12 && d.startsWith("52") ? d.slice(2) : d;
  }
  if (str(raw.correo)) out.correo = str(raw.correo)!.toLowerCase();
  if (str(raw.domicilio)) out.domicilio = str(raw.domicilio);
  if (str(raw.colonia)) out.colonia = str(raw.colonia);
  const muni = resolverMunicipio(raw.municipio ?? undefined) ?? (municipioPorDefecto ? resolverMunicipio(municipioPorDefecto) : null);
  if (muni) out.municipio = muni;
  if (typeof raw.seccion === "number" && raw.seccion > 0) out.seccion = raw.seccion;
  if (typeof raw.diaNacimiento === "number") out.diaNacimiento = raw.diaNacimiento;
  if (typeof raw.mesNacimiento === "number") out.mesNacimiento = raw.mesNacimiento;
  if (typeof raw.anioNacimiento === "number") out.anioNacimiento = raw.anioNacimiento;
  if (raw.categoriaIncidencia) out.categoriaIncidencia = raw.categoriaIncidencia;
  if (raw.categoriaEscucha) out.categoriaEscucha = raw.categoriaEscucha;
  if (str(raw.titulo)) out.titulo = str(raw.titulo);
  if (str(raw.descripcion)) out.descripcion = str(raw.descripcion);
  if (str(raw.articuloApoyo)) out.articuloApoyo = str(raw.articuloApoyo);
  if (typeof raw.cantidadApoyo === "number") out.cantidadApoyo = raw.cantidadApoyo;
  if (str(raw.folioApoyo)) out.folioApoyo = str(raw.folioApoyo);
  if (raw.rolUsuario) out.rolUsuario = raw.rolUsuario;
  return out;
}

const MODELOS_OBSOLETOS = /^gemini-(1\.5|2\.0|2\.5)-/i;

function modeloGeminiVigente(): string {
  const configurado = process.env.GEMINI_MODEL?.trim();
  if (!configurado || MODELOS_OBSOLETOS.test(configurado)) {
    return "gemini-4-hydrogen";
  }
  return configurado;
}

const MUESTRA_MUNICIPIOS = MUNICIPIOS_JALISCO.slice(0, 20).map((m) => m.name).join(", ");

export async function interpretarMensajeWhatsapp(entrada: EntradaInterpretacion): Promise<ResultadoConTranscripcion> {
  // 1. Si no hay multimedia y el intérprete determinista ya tiene certeza alta (>= 0.88), ahorramos tokens.
  const baseReglas = interpretarConReglas(entrada.texto, entrada.esEquipo);
  if (!entrada.mediaBase64 && baseReglas.confianza >= 0.88) {
    if (!baseReglas.entidades.municipio && entrada.municipioPorDefecto) {
      baseReglas.entidades.municipio = entrada.municipioPorDefecto;
    }
    return baseReglas;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || !permitirLlamadaIA()) {
    if (!baseReglas.entidades.municipio && entrada.municipioPorDefecto) {
      baseReglas.entidades.municipio = entrada.municipioPorDefecto;
    }
    return baseReglas;
  }

  const instruccion = [
    "Eres el intérprete estructurado de WhatsApp para Jalisco OS (CRM territorial en Jalisco, México).",
    `Quien escribe es: ${entrada.esEquipo ? "INTEGRANTE DEL EQUIPO (brigadista, capturista, líder o administración)" : "CIUDADANO / VECINO"}.`,
    entrada.municipioPorDefecto ? `Municipio por defecto del remitente: ${entrada.municipioPorDefecto}.` : "",
    "Extrae intención y datos del mensaje en español de México. Nunca inventes teléfonos, fechas ni nombres que no estén en el mensaje o audio/imagen.",
    `Ejemplos de municipios de Jalisco: ${MUESTRA_MUNICIPIOS}, Tonalá, Zapopan, Guadalajara, San Pedro Tlaquepaque, Tlajomulco de Zúñiga.`,
    "Si es audio, pon la transcripción limpia en `transcripcion`. Si es foto de un problema en la calle (bache, fuga, luminaria), clasifícalo como `registrar_incidencia`.",
    "Si menciona un ciudadano con nombre y datos (teléfono, domicilio, colonia, cumpleaños o apoyo como tinaco/calentador/despensa) y es equipo, usa `crear_ciudadano`.",
    "Si es ciudadano pidiendo hablar con una persona, usa `hablar_con_humano`. Responde solo el JSON del esquema."
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const ai = new GoogleGenAI({ apiKey });
    const bloques: Array<
      | { type: "text"; text: string }
      | { type: "audio"; data: string; mime_type: string }
      | { type: "image"; data: string; mime_type: string }
    > = [{ type: "text", text: `${instruccion}\n\nMensaje recibido:\n${entrada.texto || "(sin texto, revisar adjunto)"}` }];

    if (entrada.mediaBase64 && entrada.mediaMimeType) {
      if (entrada.mediaMimeType.startsWith("audio/")) {
        bloques.push({ type: "audio", data: entrada.mediaBase64, mime_type: entrada.mediaMimeType });
      } else if (entrada.mediaMimeType.startsWith("image/")) {
        bloques.push({ type: "image", data: entrada.mediaBase64, mime_type: entrada.mediaMimeType });
      }
    }

    const interaccion = await ai.interactions.create({
      model: modeloGeminiVigente(),
      input: bloques,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: JSON_SCHEMA_SALIDA
      }
    });

    const salida = interaccion.output_text;
    if (!salida) return baseReglas;

    const parsed = esquemaRespuestaIA.safeParse(JSON.parse(salida));
    if (!parsed.success) return baseReglas;

    const entidades = limpiarEntidades(parsed.data.entidades, entrada.municipioPorDefecto);
    return {
      intencion: parsed.data.intencion,
      confianza: parsed.data.confianza,
      urgencia: parsed.data.urgencia,
      entidades,
      camposFaltantes: parsed.data.camposFaltantes,
      respuestaSugerida: parsed.data.respuestaSugerida,
      transcripcion: parsed.data.transcripcion ?? undefined,
      fuente: "gemini"
    };
  } catch (error) {
    console.warn("[whatsapp-ia] Falló la interpretación con Gemini; se usa respaldo local.", {
      motivo: error instanceof Error ? error.message : String(error)
    });
    if (!baseReglas.entidades.municipio && entrada.municipioPorDefecto) {
      baseReglas.entidades.municipio = entrada.municipioPorDefecto;
    }
    return baseReglas;
  }
}
