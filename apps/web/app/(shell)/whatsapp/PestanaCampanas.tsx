"use client";

import { useCallback, useRef, useState } from "react";
import { CheckCircle, Loader2, Megaphone, Pause, Pencil, Play, RefreshCw, XCircle } from "lucide-react";

import { HojaInferior } from "@/components/HojaInferior";
import { avisar } from "@/lib/avisos";
import { nuevaClave } from "@/lib/cola-de-envios";
import { MUNICIPIOS_JALISCO } from "@/lib/municipios-jalisco";
import { revisarMarcadores, TOPE_DE_CAMPANA, vistaPrevia, vistaPreviaSinDatos } from "@/lib/whatsapp-dominio";

import { EditorDeMensaje, GloboDeMensaje, problemaDelMensaje, siLeFalta } from "./EditorDeMensaje";
import { cifra, pedirJson, personas, textoDeRitmo } from "./peticiones";
import { VentanaConfirmar } from "./VentanaConfirmar";

export type CampanaItem = {
  id: string;
  name: string;
  kind: string;
  status: string;
  messageTemplate: string;
  totalTargeted: number;
  totalSent: number;
  totalFailed: number;
  municipalityName: string | null;
  createdAt: string;
};

/** Lo que regresa «Calcular destinatarios» (`previewOnly`): el tope y el ritmo (F8) y a cuántos les falta la colonia o el municipio (T1). */
type RespuestaDeConteo = {
  totalElegibles: number;
  totalSinTope?: number;
  tope?: number;
  limiteDiario?: number;
  sinColonia?: number;
  sinMunicipio?: number;
};
type Faltantes = { sinColonia: number; sinMunicipio: number };
type Conteo = { total: number; totalSinTope: number; tope: number } & Faltantes;

const numero = (n: unknown) => (typeof n === "number" && n > 0 ? n : 0);

/**
 * «A 812 personas les falta la colonia y a 3 personas el municipio», solo de los datos que usa el mensaje,
 * o `null` si a nadie le falta lo que usa.
 */
function aQuienesLesFalta(plantilla: string, f: Faltantes): string | null {
  const usa = vistaPreviaSinDatos(plantilla, "campana")?.faltan ?? [];
  const colonia = usa.includes("colonia") ? f.sinColonia : 0;
  const municipio = usa.includes("municipio") ? f.sinMunicipio : 0;
  const a = (n: number) => `a ${personas(n)} ${n === 1 ? "le" : "les"} falta`;
  const frase =
    colonia > 0 && municipio > 0
      ? `${a(colonia)} la colonia y a ${personas(municipio)} el municipio`
      : colonia > 0
        ? `${a(colonia)} la colonia`
        : municipio > 0
          ? `${a(municipio)} el municipio`
          : null;
  return frase ? frase.charAt(0).toUpperCase() + frase.slice(1) : null;
}

const ETIQUETA_ESTADO: Record<string, { texto: string; clase: string }> = {
  borrador: { texto: "Borrador", clase: "bg-white text-gray-800 border-gray-200" },
  enviando: { texto: "Enviando", clase: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  pausada: { texto: "Pausada", clase: "bg-amber-50 text-amber-900 border-amber-200" },
  completada: { texto: "Terminada", clase: "bg-slate-100 text-slate-700 border-slate-200" },
  cancelada: { texto: "Cancelada", clase: "bg-rose-50 text-rose-800 border-rose-200" }
};

const MENSAJE_INICIAL = "¡Hola, {{nombre}}! Te saludamos desde Jalisco OS. (Responde BAJA si no deseas recibir estos avisos.)";
const campo = "w-full min-h-[44px] px-3 rounded-xl border border-gray-200 bg-white text-base text-gray-900";

/** A cuántas personas les falta que les llegue: todo el borrador, o lo que quedó pendiente al pausar. */
function porEnviar(c: CampanaItem): number {
  return c.status === "pausada" ? Math.max(0, c.totalTargeted - c.totalSent - c.totalFailed) : c.totalTargeted;
}

function ResultadoDelConteo({ conteo, limiteDiario, plantilla }: { conteo: Conteo; limiteDiario: number; plantilla: string }) {
  if (conteo.total === 0) {
    return (
      <p role="status" className="text-xs font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-3">
        Con estos filtros no hay a quién mandarle: nadie tiene un teléfono que sirva o todos pidieron la baja.
      </p>
    );
  }
  const ritmo = textoDeRitmo(conteo.total, limiteDiario);
  const faltan = aQuienesLesFalta(plantilla, conteo);
  return (
    <div role="status" className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl p-3 space-y-1">
      <p className="font-bold">
        {conteo.totalSinTope > conteo.tope ? (
          <>
            Llegaría a <strong>{cifra(conteo.total)}</strong> de {cifra(conteo.totalSinTope)} (tope por campaña).
          </>
        ) : (
          <>
            Llegaría a <strong>{personas(conteo.total)}</strong>.
          </>
        )}
      </p>
      {ritmo && <p>{ritmo}</p>}
      {faltan && <p className="font-bold text-amber-900">{faltan}: les llega como el segundo ejemplo del mensaje.</p>}
      <p className="text-[11px] text-emerald-800">Solo cuenta a quien tiene teléfono y no pidió la baja.</p>
    </div>
  );
}

/** Corregir el nombre y el mensaje de una campaña en borrador o pausada (F6, N2). */
function EditarCampana({
  campana,
  onCerrar,
  onGuardada,
  onDesactualizada
}: {
  campana: CampanaItem;
  onCerrar: () => void;
  onGuardada: () => void;
  /** La campaña cambió mientras se editaba (alguien la aprobó) o no se supo si se guardó: hay que releer la lista. */
  onDesactualizada: (cerrar: boolean) => void;
}) {
  const [nombre, setNombre] = useState(campana.name);
  const [texto, setTexto] = useState(campana.messageTemplate);
  const [guardando, setGuardando] = useState(false);
  const [problemaServidor, setProblemaServidor] = useState<string | null>(null);

  const problemaNombre = nombre.trim() ? null : "Escribe el nombre de la campaña.";
  const listo = problemaNombre === null && problemaDelMensaje(texto, "campana") === null;

  async function guardar() {
    if (!listo || guardando) return;
    setGuardando(true);
    setProblemaServidor(null);
    try {
      const r = await pedirJson<{ ok: boolean }>(
        `/api/whatsapp/campanas/${campana.id}`,
        "PATCH",
        { accion: "editar", name: nombre.trim(), messageTemplate: texto.trim() },
        "No se guardaron los cambios. Vuelve a intentarlo."
      );
      if (!r.ok) {
        // 409/404: alguien la aprobó, la canceló o ya no está a su alcance; la ventana se cierra y la
        // tarjeta enseña su estado real (U5). Sin conexión, la lista se relee por si sí se guardó.
        if (r.status === 409 || r.status === 404) {
          avisar(r.mensaje, "error");
          onDesactualizada(true);
          return;
        }
        if (r.status === 0) onDesactualizada(false);
        setProblemaServidor(r.mensaje);
        return;
      }
      avisar(
        campana.status === "pausada"
          ? `Guardado: ${nombre.trim()}. Lo que falta por salir ya lleva el texto nuevo.`
          : `Guardado: ${nombre.trim()}.`,
        "exito"
      );
      onGuardada();
    } finally {
      setGuardando(false);
    }
  }

  return (
    <HojaInferior
      abierta
      titulo={`Editar: ${campana.name}`}
      subtitulo={campana.status === "pausada" ? "Campaña pausada" : "Borrador"}
      onCerrar={onCerrar}
      ocupado={guardando}
      pie={
        <div className="space-y-2">
          {problemaServidor && (
            <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm font-bold text-rose-800">
              {problemaServidor}
            </p>
          )}
          {problemaNombre && <p className="text-xs font-bold text-amber-800">{problemaNombre}</p>}
          <button
            type="button"
            onClick={() => void guardar()}
            disabled={!listo || guardando}
            className="w-full min-h-[52px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-base font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {guardando && <Loader2 size={18} className="animate-spin" aria-hidden="true" />}
            Guardar cambios
          </button>
        </div>
      }
    >
      <div>
        <label htmlFor={`camp-${campana.id}-nombre`} className="block text-xs font-bold text-gray-700 mb-1">
          Nombre de la campaña *
        </label>
        <input
          id={`camp-${campana.id}-nombre`}
          name="name"
          maxLength={120}
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          className={campo}
        />
      </div>
      <EditorDeMensaje
        id={`camp-${campana.id}-mensaje`}
        etiqueta="Mensaje *"
        tipo="campana"
        valor={texto}
        onCambio={setTexto}
        nota={campana.status === "pausada" ? "Lo que ya salió no cambia: el texto nuevo es para lo que falta por salir." : undefined}
      />
    </HojaInferior>
  );
}

/**
 * «Conmemorativos y campañas»: el alta (sin «Tipo», que no hacía nada: F9) con el editor de mensaje y el
 * conteo real con tope y ritmo (F8); la lista con el texto completo, «Editar» (F6) y una pregunta antes de
 * aprobar o cancelar (F5). Todos los botones miden 44 px y «Cancelar» va aparte (F12).
 */
export function PestanaCampanas({
  campanasIniciales,
  esMaestro,
  municipioUsuario,
  limiteDiario,
  puedeCrearCampanas
}: {
  campanasIniciales: CampanaItem[];
  esMaestro: boolean;
  municipioUsuario: string | null;
  /** Mensajes masivos por día que manda la línea (el mismo número que respeta el envío). */
  limiteDiario: number;
  /** Quien administra sin municipio no puede crear campañas (saldrían «estatales»): no se le ofrece el alta (U1). */
  puedeCrearCampanas: boolean;
}) {
  const [campanas, setCampanas] = useState<CampanaItem[]>(campanasIniciales);
  const [nombre, setNombre] = useState("");
  const [mensaje, setMensaje] = useState(MENSAJE_INICIAL);
  const [municipio, setMunicipio] = useState(esMaestro ? "" : municipioUsuario ?? "");
  const [militancia, setMilitancia] = useState("todas");
  const [soloOptIn, setSoloOptIn] = useState(false);
  const [conteo, setConteo] = useState<Conteo | null>(null);
  const [limite, setLimite] = useState(limiteDiario);
  const [calculando, setCalculando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [actualizando, setActualizando] = useState(false);
  // Campañas que esperan respuesta: sus botones se bloquean mientras tanto. La referencia frena el doble
  // toque antes de que la pantalla alcance a deshabilitar el botón.
  const [ocupadas, setOcupadas] = useState<ReadonlySet<string>>(() => new Set());
  const enCurso = useRef(new Set<string>());
  const [enEdicion, setEnEdicion] = useState<CampanaItem | null>(null);
  const [aprobando, setAprobando] = useState<CampanaItem | null>(null);
  const [cancelando, setCancelando] = useState<CampanaItem | null>(null);
  // A cuántos de la campaña por aprobar les falta la colonia o el municipio (se pide al abrir la ventana).
  const [faltanAlAprobar, setFaltanAlAprobar] = useState<Faltantes | null>(null);
  const aprobandoId = useRef<string | null>(null);
  // La misma clave mientras no se guarde: si se cae la señal y se vuelve a tocar, no sale un borrador repetido.
  const idDeEnvio = useRef<string | null>(null);

  const filtros = { municipio: municipio || undefined, militancia, soloConOptIn: soloOptIn };

  const cargarCampanas = useCallback(async (avisarSiFalla = false) => {
    const r = await pedirJson<{ items?: CampanaItem[] }>("/api/whatsapp/campanas", "GET", undefined, "No se pudo actualizar la lista.");
    if (r.ok && Array.isArray(r.datos?.items)) setCampanas(r.datos.items);
    else if (!r.ok && avisarSiFalla) avisar(r.mensaje, "error");
  }, []);

  async function actualizar() {
    setActualizando(true);
    try {
      await cargarCampanas(true);
    } finally {
      setActualizando(false);
    }
  }

  async function calcular() {
    if (calculando) return;
    setCalculando(true);
    try {
      const r = await pedirJson<RespuestaDeConteo>(
        "/api/whatsapp/campanas",
        "POST",
        { previewOnly: true, segmentFilters: filtros },
        "No se pudo calcular a cuántas personas llegaría.",
        undefined,
        { soloConsulta: true }
      );
      if (!r.ok) {
        avisar(r.mensaje, "error");
        return;
      }
      const total = Number(r.datos.totalElegibles) || 0;
      setConteo({
        total,
        totalSinTope: typeof r.datos.totalSinTope === "number" ? r.datos.totalSinTope : total,
        tope: typeof r.datos.tope === "number" ? r.datos.tope : TOPE_DE_CAMPANA,
        sinColonia: numero(r.datos.sinColonia),
        sinMunicipio: numero(r.datos.sinMunicipio)
      });
      if (typeof r.datos.limiteDiario === "number" && r.datos.limiteDiario > 0) setLimite(r.datos.limiteDiario);
    } finally {
      setCalculando(false);
    }
  }

  const problemaMensaje = problemaDelMensaje(mensaje, "campana");
  const puedeGuardar = nombre.trim().length > 0 && problemaMensaje === null && !guardando;

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    if (!puedeGuardar) return;
    setGuardando(true);
    try {
      // Dentro del `try`: si algo truena aquí, el botón se suelta igual (U2). `nuevaClave` sirve también sin HTTPS.
      idDeEnvio.current ??= nuevaClave();
      const r = await pedirJson<{ totalTargeted?: number }>(
        "/api/whatsapp/campanas",
        "POST",
        { name: nombre.trim(), messageTemplate: mensaje.trim(), segmentFilters: filtros, clientRequestId: idDeEnvio.current },
        "No se pudo guardar la campaña. Vuelve a intentarlo."
      );
      if (!r.ok) {
        avisar(r.mensaje, "error");
        return;
      }
      idDeEnvio.current = null;
      setNombre("");
      setConteo(null);
      avisar(`Borrador guardado para ${personas(r.datos.totalTargeted ?? 0)}. Revísalo y toca «Aprobar y enviar».`, "exito");
      await cargarCampanas();
    } finally {
      setGuardando(false);
    }
  }

  async function accionCampana(c: CampanaItem, accion: "aprobar" | "pausar" | "cancelar") {
    if (enCurso.current.has(c.id)) return;
    enCurso.current.add(c.id);
    setOcupadas((prev) => new Set(prev).add(c.id));
    try {
      const r = await pedirJson<{ encolados?: number }>(
        `/api/whatsapp/campanas/${c.id}`,
        "PATCH",
        { accion },
        "No se pudo actualizar la campaña. Vuelve a intentarlo.",
        // Aprobar arma y pone en fila hasta 5,000 mensajes en una sola petición: se le da más tiempo.
        accion === "aprobar" ? 120_000 : undefined
      );
      if (!r.ok) {
        avisar(r.mensaje, "error");
        // Otra persona pudo aprobarla o pausarla, o no se supo si quedó hecho: la tarjeta enseña lo que de verdad hay (U5).
        void cargarCampanas();
        return;
      }
      avisar(
        accion === "aprobar"
          ? `Campaña aprobada: ${cifra(r.datos.encolados ?? 0)} mensajes en fila. Salen poco a poco para que no bloqueen la línea.`
          : accion === "pausar"
            ? "Campaña pausada: lo que falta no sale hasta que la reanudes."
            : "Campaña cancelada: lo que faltaba ya no sale.",
        "exito"
      );
      await cargarCampanas();
    } finally {
      enCurso.current.delete(c.id);
      setOcupadas((prev) => {
        const siguen = new Set(prev);
        siguen.delete(c.id);
        return siguen;
      });
    }
  }

  /** Abre la pregunta de «Aprobar y enviar» y pide a cuántos de esa campaña les falta la colonia o el municipio (T1). */
  function abrirAprobar(c: CampanaItem) {
    setAprobando(c);
    setFaltanAlAprobar(null);
    aprobandoId.current = c.id;
    if (!vistaPreviaSinDatos(c.messageTemplate, "campana")) return;
    void pedirJson<RespuestaDeConteo>(
      "/api/whatsapp/campanas",
      "POST",
      { previewOnly: true, campaignId: c.id },
      "No se pudo calcular a quién le falta la colonia.",
      undefined,
      { soloConsulta: true }
    ).then((r) => {
      if (r.ok && aprobandoId.current === c.id) {
        setFaltanAlAprobar({ sinColonia: numero(r.datos.sinColonia), sinMunicipio: numero(r.datos.sinMunicipio) });
      }
    });
  }

  function cerrarAprobar() {
    aprobandoId.current = null;
    setAprobando(null);
  }

  const aEnviar = aprobando ? porEnviar(aprobando) : 0;
  const ritmoAprobar = textoDeRitmo(aEnviar, limite);
  const sinDatosAlAprobar = aprobando ? vistaPreviaSinDatos(aprobando.messageTemplate, "campana") : null;
  const faltanEnLaCampana = aprobando && faltanAlAprobar ? aQuienesLesFalta(aprobando.messageTemplate, faltanAlAprobar) : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {!puedeCrearCampanas ? (
        <div className="lg:col-span-5 bg-white rounded-3xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-2 min-w-0">
          <div className="flex items-center gap-2">
            <Megaphone size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
            <h2 className="font-black text-base text-gray-900">Nueva campaña o conmemorativo</h2>
          </div>
          <p className="text-sm text-gray-600">
            Todavía no tienes municipio. Pide a la administración estatal que te asigne uno y aquí podrás mandar campañas de tu municipio.
          </p>
        </div>
      ) : (
      <form onSubmit={crear} className="lg:col-span-5 bg-white rounded-3xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-4 min-w-0">
        <div className="flex items-center gap-2">
          <Megaphone size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
          <h2 className="font-black text-base text-gray-900">Nueva campaña o conmemorativo</h2>
        </div>

        <div>
          <label htmlFor="camp-nombre" className="block text-xs font-bold text-gray-700 mb-1">
            Nombre de la campaña *
          </label>
          <input
            id="camp-nombre"
            name="name"
            required
            maxLength={120}
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            placeholder="Ej. Felicitación Día de las Madres"
            className={campo}
          />
        </div>

        <div className={`grid grid-cols-1 gap-3 ${esMaestro ? "sm:grid-cols-2" : ""}`}>
          <div>
            <label htmlFor="camp-militancia" className="block text-xs font-bold text-gray-700 mb-1">
              ¿A quiénes?
            </label>
            <select
              id="camp-militancia"
              name="militancia"
              value={militancia}
              onChange={(e) => {
                setMilitancia(e.target.value);
                setConteo(null);
              }}
              className={campo}
            >
              <option value="todas">Todos los ciudadanos</option>
              <option value="confirmada">PAN Confirmada</option>
              <option value="declarada">PAN Declarada</option>
            </select>
          </div>

          {esMaestro && (
            <div>
              <label htmlFor="camp-municipio" className="block text-xs font-bold text-gray-700 mb-1">
                Municipio
              </label>
              <select
                id="camp-municipio"
                name="municipio"
                value={municipio}
                onChange={(e) => {
                  setMunicipio(e.target.value);
                  setConteo(null);
                }}
                className={campo}
              >
                <option value="">Todos los municipios</option>
                {MUNICIPIOS_JALISCO.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <label htmlFor="camp-optin" className="flex items-center gap-3 min-h-[44px] cursor-pointer">
          <input
            id="camp-optin"
            name="soloConOptIn"
            type="checkbox"
            checked={soloOptIn}
            onChange={(e) => {
              setSoloOptIn(e.target.checked);
              setConteo(null);
            }}
            className="w-5 h-5 shrink-0 accent-emerald-600"
          />
          <span className="text-xs font-semibold text-gray-700">Solo a quienes ya aceptaron recibir mensajes por WhatsApp</span>
        </label>

        <EditorDeMensaje id="camp-mensaje" etiqueta="Mensaje *" tipo="campana" valor={mensaje} onCambio={setMensaje} />

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void calcular()}
            disabled={calculando}
            className="min-h-[44px] px-4 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-xs font-extrabold text-gray-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {calculando && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
            Calcular destinatarios
          </button>
          <button
            type="submit"
            disabled={!puedeGuardar}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {guardando && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
            {guardando ? "Guardando…" : "Guardar borrador"}
          </button>
        </div>

        {conteo && <ResultadoDelConteo conteo={conteo} limiteDiario={limite} plantilla={mensaje} />}
      </form>
      )}

      <div className="lg:col-span-7 bg-white rounded-3xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-4 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-black text-base text-gray-900">Campañas recientes</h2>
          <button
            type="button"
            onClick={() => void actualizar()}
            disabled={actualizando}
            className="min-h-[44px] px-3 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={14} className={actualizando ? "animate-spin" : ""} aria-hidden="true" /> Actualizar
          </button>
        </div>

        {campanas.length === 0 ? (
          <p className="text-sm text-gray-500 py-8 text-center">Aún no hay campañas creadas.</p>
        ) : (
          <div className="space-y-3">
            {campanas.map((c) => {
              const estado = ETIQUETA_ESTADO[c.status] ?? { texto: c.status, clase: "bg-white text-gray-800 border-gray-200" };
              const editable = c.status === "borrador" || c.status === "pausada";
              const sigueViva = c.status !== "completada" && c.status !== "cancelada";
              const trabajando = ocupadas.has(c.id);
              // Lo guardado antes de que se revisaran los marcadores («{nombre}») no se puede aprobar así (T6).
              const conError = editable && !revisarMarcadores(c.messageTemplate, "campana").ok;
              return (
                <div key={c.id} className="p-4 rounded-2xl border border-gray-200 bg-slate-50/50 space-y-2 min-w-0">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-extrabold text-sm text-gray-900 break-words">{c.name}</p>
                      <p className="text-[11px] text-gray-500">
                        {c.municipalityName || "Estatal"} · {cifra(c.totalSent)} de {cifra(c.totalTargeted)} enviados
                        {c.totalFailed > 0 ? ` · ${cifra(c.totalFailed)} no salieron` : ""}
                      </p>
                    </div>
                    <span className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-black border ${estado.clase}`}>{estado.texto}</span>
                  </div>
                  <p className="text-xs text-gray-700 whitespace-pre-wrap break-words">{c.messageTemplate}</p>
                  {conError && (
                    <p className="text-[11px] font-bold text-rose-800">Mensaje con un error: tócale «Editar» para corregirlo antes de enviar.</p>
                  )}

                  {(editable || c.status === "enviando") && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {editable && (
                        <button
                          type="button"
                          onClick={() => abrirAprobar(c)}
                          disabled={trabajando}
                          className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          {c.status === "pausada" ? <Play size={14} aria-hidden="true" /> : <CheckCircle size={14} aria-hidden="true" />}
                          {c.status === "pausada" ? "Reanudar envío" : "Aprobar y enviar"}
                        </button>
                      )}
                      {editable && (
                        <button
                          type="button"
                          onClick={() => setEnEdicion(c)}
                          disabled={trabajando}
                          className="min-h-[44px] px-4 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-gray-800 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <Pencil size={14} aria-hidden="true" /> Editar
                        </button>
                      )}
                      {c.status === "enviando" && (
                        <button
                          type="button"
                          onClick={() => void accionCampana(c, "pausar")}
                          disabled={trabajando}
                          className="min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          {trabajando ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
                          Pausar envío
                        </button>
                      )}
                    </div>
                  )}

                  {sigueViva && (
                    // Aparte y abajo, lejos de «Aprobar y enviar»: cancelar ya no tiene vuelta.
                    <div className="flex justify-end pt-3 mt-1 border-t border-gray-200">
                      <button
                        type="button"
                        onClick={() => setCancelando(c)}
                        disabled={trabajando}
                        className="min-h-[44px] px-4 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <XCircle size={14} aria-hidden="true" /> Cancelar campaña
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {enEdicion && (
        <EditarCampana
          key={enEdicion.id}
          campana={enEdicion}
          onCerrar={() => setEnEdicion(null)}
          onGuardada={() => {
            setEnEdicion(null);
            void cargarCampanas();
          }}
          onDesactualizada={(cerrar) => {
            if (cerrar) setEnEdicion(null);
            void cargarCampanas();
          }}
        />
      )}

      {aprobando && (
        <VentanaConfirmar
          abierta
          titulo={aprobando.status === "pausada" ? `¿Reanudar «${aprobando.name}»?` : `¿Enviar «${aprobando.name}»?`}
          subtitulo={aprobando.municipalityName || "Estatal"}
          textoSi={aEnviar > 0 ? `Sí, enviar a ${personas(aEnviar)}` : "Sí, aprobar"}
          ocupado={ocupadas.has(aprobando.id)}
          onVolver={cerrarAprobar}
          onSi={() => {
            const c = aprobando;
            if (enCurso.current.has(c.id)) return;
            void accionCampana(c, "aprobar").finally(cerrarAprobar);
          }}
        >
          <div>
            <p className="text-xs font-bold text-gray-700">Así le llegará a cada persona (ejemplo):</p>
            <GloboDeMensaje>{vistaPrevia(aprobando.messageTemplate, "campana")}</GloboDeMensaje>
            <p className="mt-1 text-[11px] text-gray-500">Con datos de ejemplo; a cada quien le llega con su nombre y sus datos.</p>
          </div>
          {sinDatosAlAprobar && (faltanAlAprobar === null || faltanEnLaCampana) && (
            <div>
              <p className="text-xs font-bold text-amber-900">
                {faltanEnLaCampana ? `${faltanEnLaCampana}. Les llegará así:` : siLeFalta(sinDatosAlAprobar.faltan)}
              </p>
              <GloboDeMensaje>{sinDatosAlAprobar.texto}</GloboDeMensaje>
            </div>
          )}
          <ul className="list-disc pl-5 space-y-1.5 text-sm text-gray-800">
            <li>
              {aEnviar > 0 ? (
                <>
                  Le llegaría a unas <strong>{personas(aEnviar)}</strong>.
                </>
              ) : (
                "Con los filtros de esta campaña ahora no hay a quién mandarle."
              )}
            </li>
            {ritmoAprobar && <li>{ritmoAprobar}</li>}
            <li>Entre las 9 de la noche y las 8 de la mañana no sale nada.</li>
            <li>Lo que ya salió no se puede recoger; lo que falta sí se puede pausar.</li>
          </ul>
        </VentanaConfirmar>
      )}

      {cancelando && (
        <VentanaConfirmar
          abierta
          peligro
          titulo={`¿Cancelar «${cancelando.name}»?`}
          textoSi="Sí, cancelar campaña"
          ocupado={ocupadas.has(cancelando.id)}
          onVolver={() => setCancelando(null)}
          onSi={() => {
            const c = cancelando;
            if (enCurso.current.has(c.id)) return;
            void accionCampana(c, "cancelar").finally(() => setCancelando(null));
          }}
        >
          <p className="text-sm font-bold text-rose-800">Ya no se podrá reanudar.</p>
          <p className="text-sm text-gray-700">
            Lo que falta por salir ya no sale, y lo que ya salió no se puede recoger.
            {cancelando.status === "enviando" ? " Si solo quieres detenerla un rato, mejor toca «Pausar envío»." : ""}
          </p>
        </VentanaConfirmar>
      )}
    </div>
  );
}
