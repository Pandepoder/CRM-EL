/**
 * Lo que se le dice a quien opera cuando se cayó la conexión al guardar algo. «No supimos»: `fetch` también
 * falla si la señal se va después de que el servidor ya guardó.
 */
export const SIN_SENAL = "Sin conexión: no supimos si se guardó. Revisa tu señal y vuelve a intentarlo.";
/** Lo mismo cuando solo se consultaba (actualizar una lista, calcular destinatarios): no había nada que guardar. */
export const SIN_SENAL_AL_CONSULTAR = "Sin conexión: revisa tu señal y vuelve a intentarlo.";
const MUY_LENTA = "La conexión está muy lenta. Vuelve a intentarlo.";

/** Cuánto se espera una respuesta antes de soltar el botón (con señal mala, `fetch` puede no terminar nunca). */
const ESPERA_POR_OMISION_MS = 25_000;

export type RespuestaDeApi<T> = { ok: true; datos: T } | { ok: false; status: number; mensaje: string };

/**
 * Pide a una ruta de WhatsApp y nunca se queda trabada: sin señal, si tarda de más o si el servidor no
 * responde JSON, regresa un `mensaje` en español para `avisar` (el de la ruta, `{ code, message }`, o `siFalla`).
 * Un GET, o un POST con `soloConsulta` (la vista previa), no habla de «guardar» cuando falla la conexión.
 */
export async function pedirJson<T>(
  url: string,
  metodo: "GET" | "POST" | "PATCH",
  cuerpo: unknown,
  siFalla: string,
  esperaMs: number = ESPERA_POR_OMISION_MS,
  opciones: { soloConsulta?: boolean } = {}
): Promise<RespuestaDeApi<T>> {
  const soloConsulta = metodo === "GET" || opciones.soloConsulta === true;
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), esperaMs);
  const init: RequestInit = { method: metodo, cache: "no-store", signal: corte.signal };
  if (cuerpo !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(cuerpo);
  }
  try {
    let r: Response;
    try {
      r = await fetch(url, init);
    } catch {
      if (!corte.signal.aborted) return { ok: false, status: 0, mensaje: soloConsulta ? SIN_SENAL_AL_CONSULTAR : SIN_SENAL };
      return {
        ok: false,
        status: 0,
        mensaje: soloConsulta ? MUY_LENTA : "Tardó demasiado y no supimos si quedó hecho. Revisa la lista antes de volver a intentarlo."
      };
    }
    let datos: unknown = null;
    try {
      datos = await r.json();
    } catch {
      datos = null;
    }
    if (!r.ok) {
      const mensaje =
        datos && typeof datos === "object" && "message" in datos && typeof datos.message === "string" && datos.message.trim()
          ? datos.message
          : siFalla;
      return { ok: false, status: r.status, mensaje };
    }
    return { ok: true, datos: datos as T };
  } finally {
    clearTimeout(reloj);
  }
}

const formato = new Intl.NumberFormat("es-MX");

/** 5000 → «5,000». */
export function cifra(n: number): string {
  return formato.format(n);
}

/**
 * Cuánto tarda en salir un envío masivo a ese ritmo (F5, F8): «Salen unos 150 mensajes al día: tardaría
 * unos 34 días.» `null` si no hay a quién mandarle o no se sabe el ritmo.
 */
export function textoDeRitmo(personas: number, limiteDiario: number): string | null {
  if (!(personas > 0) || !(limiteDiario > 0)) return null;
  const dias = Math.ceil(personas / limiteDiario);
  return `Salen unos ${cifra(limiteDiario)} mensajes al día: ${dias <= 1 ? "saldría en un día" : `tardaría unos ${cifra(dias)} días`}.`;
}

/** «1 persona», «5,000 personas». */
export function personas(n: number): string {
  return `${cifra(n)} ${n === 1 ? "persona" : "personas"}`;
}
