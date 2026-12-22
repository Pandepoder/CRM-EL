"use client";

import { useCallback, useRef, useState } from "react";
import { Bell, Loader2, Pencil, RefreshCw } from "lucide-react";

import { HojaInferior } from "@/components/HojaInferior";
import { avisar } from "@/lib/avisos";
import {
  HORA_MAXIMA_DE_ENVIO,
  HORA_MINIMA_DE_ENVIO,
  fechaConmemorativaValida,
  horaDeEnvioValida,
  revisarMarcadores,
  type TipoDeMensaje
} from "@/lib/whatsapp-dominio";

import { EditorDeMensaje, problemaDelMensaje } from "./EditorDeMensaje";
import { pedirJson } from "./peticiones";

export type ReglaItem = {
  id: string;
  kind: string;
  name: string;
  messageTemplate: string;
  month: number | null;
  day: number | null;
  sendHour: number;
  enabled: boolean;
  municipalityId: string | null;
  /** `null` = estatal. */
  municipalityName: string | null;
  /** Lo decide el servidor: el maestro, todas; la administración municipal, solo las de su municipio. */
  puedeEditar: boolean;
};

const ETIQUETA_TIPO_REGLA: Record<string, string> = {
  cumpleanos: "Cumpleaños",
  fecha_conmemorativa: "Fecha conmemorativa",
  agenda_diaria: "Agenda de la mañana",
  stock_bajo: "Logística por agotarse",
  incidencias_rezagadas: "Incidencias +7 días"
};

const TIPOS_DE_REGLA: ReadonlySet<string> = new Set(["cumpleanos", "fecha_conmemorativa", "agenda_diaria", "stock_bajo", "incidencias_rezagadas"]);

function tipoDeRegla(kind: string): TipoDeMensaje | null {
  return TIPOS_DE_REGLA.has(kind) ? (kind as TipoDeMensaje) : null;
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"] as const;
const DIAS_POR_MES = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const diasDelMes = (mes: number) => DIAS_POR_MES[mes - 1] ?? 31;
const nombreDelMes = (mes: number) => MESES[mes - 1] ?? "";
const HORAS = Array.from({ length: HORA_MAXIMA_DE_ENVIO - HORA_MINIMA_DE_ENVIO + 1 }, (_, i) => HORA_MINIMA_DE_ENVIO + i);

const campo = "w-full min-h-[44px] px-3 rounded-xl border border-gray-200 bg-white text-base text-gray-900";

type ValoresDeRegla = { nombre: string; dia: number; mes: number; hora: number; texto: string };

const NUEVA_FECHA: ValoresDeRegla = {
  nombre: "",
  dia: 10,
  mes: 5,
  hora: 9,
  texto: "¡Hola, {{nombre}}! Te deseamos un gran día desde Jalisco OS."
};

/** Lo que falta fuera del mensaje (nombre, fecha, hora), o `null`. El mensaje lo revisa su propio cuadro. */
function problemaDeDatos(v: ValoresDeRegla, conFecha: boolean): string | null {
  if (conFecha && v.nombre.trim().length < 2) return "Escribe el nombre de la fecha.";
  if (conFecha && !fechaConmemorativaValida(v.dia, v.mes)) return "Esa fecha no existe: revisa el día y el mes.";
  if (!horaDeEnvioValida(v.hora)) return "Elige una hora de 8 a 20 h.";
  return null;
}

function ambitoDe(r: ReglaItem): string {
  return r.municipalityId ? r.municipalityName ?? "Municipal" : "Estatal";
}

function cuandoSale(r: ReglaItem): string {
  const fecha = r.day && r.month ? `${r.day} de ${nombreDelMes(r.month)} · ` : "";
  return `${fecha}${r.sendHour}:00 h`;
}

function SelectorDeHora({ id, valor, onCambio }: { id: string; valor: number; onCambio: (hora: number) => void }) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-bold text-gray-700 mb-1">
        Hora de envío
      </label>
      <select id={id} name="sendHour" value={valor} onChange={(e) => onCambio(Number(e.target.value))} className={campo}>
        {HORAS.map((h) => (
          <option key={h} value={h}>
            {h}:00 h
          </option>
        ))}
      </select>
      <p className="mt-1 text-[11px] text-gray-500">De 8 a 20 h; de noche no se manda nada.</p>
    </div>
  );
}

function SelectorDeFecha({
  idBase,
  dia,
  mes,
  onCambio
}: {
  idBase: string;
  dia: number;
  mes: number;
  onCambio: (dia: number, mes: number) => void;
}) {
  const dias = Array.from({ length: diasDelMes(mes) }, (_, i) => i + 1);
  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor={`${idBase}-dia`} className="block text-xs font-bold text-gray-700 mb-1">
            Día
          </label>
          <select id={`${idBase}-dia`} name="day" value={dia} onChange={(e) => onCambio(Number(e.target.value), mes)} className={campo}>
            {dias.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${idBase}-mes`} className="block text-xs font-bold text-gray-700 mb-1">
            Mes
          </label>
          <select
            id={`${idBase}-mes`}
            name="month"
            value={mes}
            // Al cambiar a un mes más corto, el día se acomoda (31 de marzo → 30 de abril): nunca queda una fecha que no existe.
            onChange={(e) => {
              const nuevoMes = Number(e.target.value);
              onCambio(Math.min(dia, diasDelMes(nuevoMes)), nuevoMes);
            }}
            className={campo}
          >
            {MESES.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </div>
      {dia === 29 && mes === 2 && <p className="mt-1 text-[11px] font-bold text-amber-800">El 29 de febrero solo sale en años bisiestos.</p>}
    </div>
  );
}

/** Ventana para cambiar el mensaje, la hora y (en fechas conmemorativas) el nombre y el día de una regla (F1, N2, F7). */
function EditarRegla({
  regla,
  tipo,
  onCerrar,
  onGuardada
}: {
  regla: ReglaItem;
  tipo: TipoDeMensaje;
  onCerrar: () => void;
  onGuardada: () => void;
}) {
  const conFecha = tipo === "fecha_conmemorativa";
  // Una regla vieja puede traer una hora de noche o una fecha que no existe: se acomoda y se avisa.
  const mesInicial = regla.month && regla.month >= 1 && regla.month <= 12 ? regla.month : 1;
  const diaInicial = Math.min(Math.max(regla.day ?? 1, 1), diasDelMes(mesInicial));
  const horaInicial = horaDeEnvioValida(regla.sendHour)
    ? regla.sendHour
    : regla.sendHour > HORA_MAXIMA_DE_ENVIO
      ? HORA_MAXIMA_DE_ENVIO
      : HORA_MINIMA_DE_ENVIO;
  const acomodada = horaInicial !== regla.sendHour || (conFecha && (diaInicial !== regla.day || mesInicial !== regla.month));

  const [v, setV] = useState<ValoresDeRegla>({
    nombre: regla.name,
    dia: diaInicial,
    mes: mesInicial,
    hora: horaInicial,
    texto: regla.messageTemplate
  });
  const [guardando, setGuardando] = useState(false);
  const [problemaServidor, setProblemaServidor] = useState<string | null>(null);

  const problemaDatos = problemaDeDatos(v, conFecha);
  const problemaMensaje = problemaDelMensaje(v.texto, tipo);
  const listo = problemaDatos === null && problemaMensaje === null;

  async function guardar() {
    if (!listo || guardando) return;
    setGuardando(true);
    setProblemaServidor(null);
    try {
      const r = await pedirJson<{ ok: boolean }>(
        "/api/whatsapp/reglas",
        "PATCH",
        {
          id: regla.id,
          messageTemplate: v.texto.trim(),
          sendHour: v.hora,
          ...(conFecha ? { name: v.nombre.trim(), day: v.dia, month: v.mes } : {})
        },
        "No se guardaron los cambios. Vuelve a intentarlo."
      );
      if (!r.ok) {
        setProblemaServidor(r.mensaje);
        return;
      }
      avisar(`Guardado: ${conFecha ? v.nombre.trim() : regla.name}. Lo que salga de aquí en adelante ya lleva estos cambios.`, "exito");
      onGuardada();
    } finally {
      setGuardando(false);
    }
  }

  return (
    <HojaInferior
      abierta
      titulo={`Editar: ${regla.name}`}
      subtitulo={`${ETIQUETA_TIPO_REGLA[regla.kind] ?? regla.kind} · ${ambitoDe(regla)}`}
      onCerrar={onCerrar}
      ocupado={guardando}
      pie={
        <div className="space-y-2">
          {problemaServidor && (
            <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm font-bold text-rose-800">
              {problemaServidor}
            </p>
          )}
          {problemaDatos && <p className="text-xs font-bold text-amber-800">{problemaDatos}</p>}
          <button
            type="button"
            onClick={() => void guardar()}
            disabled={!listo || guardando}
            className="w-full min-h-[52px] rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-base font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {guardando && <Loader2 size={18} className="animate-spin" aria-hidden="true" />}
            Guardar cambios
          </button>
        </div>
      }
    >
      {acomodada && (
        <p className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-bold text-amber-900">
          Tenía una fecha o una hora en la que nunca salía. Ya la acomodamos: revísala y guarda.
        </p>
      )}
      {conFecha && (
        <div>
          <label htmlFor={`regla-${regla.id}-nombre`} className="block text-xs font-bold text-gray-700 mb-1">
            Nombre de la fecha *
          </label>
          <input
            id={`regla-${regla.id}-nombre`}
            name="name"
            maxLength={120}
            value={v.nombre}
            onChange={(e) => setV({ ...v, nombre: e.target.value })}
            className={campo}
          />
        </div>
      )}
      {conFecha && <SelectorDeFecha idBase={`regla-${regla.id}`} dia={v.dia} mes={v.mes} onCambio={(dia, mes) => setV({ ...v, dia, mes })} />}
      <SelectorDeHora id={`regla-${regla.id}-hora`} valor={v.hora} onCambio={(hora) => setV({ ...v, hora })} />
      <EditorDeMensaje id={`regla-${regla.id}-texto`} etiqueta="Mensaje *" tipo={tipo} valor={v.texto} onCambio={(texto) => setV({ ...v, texto })} />
    </HojaInferior>
  );
}

/**
 * «Cumpleaños y alertas»: las reglas automáticas con de quién es cada una (estatal o de un municipio), su
 * botón Activa/Pausada solo si se puede cambiar, «Editar» y el alta de una fecha conmemorativa.
 */
export function PestanaReglas({ reglasIniciales, puedeCrearReglas }: { reglasIniciales: ReglaItem[]; puedeCrearReglas: boolean }) {
  const [reglas, setReglas] = useState<ReglaItem[]>(reglasIniciales);
  // Ids que esperan respuesta: cada botón se bloquea solo mientras espera la suya.
  const [alternando, setAlternando] = useState<ReadonlySet<string>>(() => new Set());
  const enCurso = useRef(new Set<string>());
  const [enEdicion, setEnEdicion] = useState<ReglaItem | null>(null);
  const [nueva, setNueva] = useState<ValoresDeRegla>(NUEVA_FECHA);
  const [guardando, setGuardando] = useState(false);
  // El alta de reglas no lleva clave de reenvío: esto frena el doble toque que daría dos reglas iguales (y el
  // servidor responde con la misma si llega dos veces en pocos minutos).
  const creando = useRef(false);
  const [actualizando, setActualizando] = useState(false);

  /** Relee la lista; devuelve la nueva, o `null` si no se pudo. */
  const cargarReglas = useCallback(async (avisarSiFalla = false): Promise<ReglaItem[] | null> => {
    const r = await pedirJson<{ items?: ReglaItem[] }>("/api/whatsapp/reglas", "GET", undefined, "No se pudo actualizar la lista.");
    if (r.ok && Array.isArray(r.datos?.items)) {
      setReglas(r.datos.items);
      return r.datos.items;
    }
    if (!r.ok && avisarSiFalla) avisar(r.mensaje, "error");
    return null;
  }, []);

  async function actualizar() {
    setActualizando(true);
    try {
      await cargarReglas(true);
    } finally {
      setActualizando(false);
    }
  }

  const cerrarEdicion = useCallback(() => setEnEdicion(null), []);

  async function alternar(regla: ReglaItem) {
    if (!regla.puedeEditar || enCurso.current.has(regla.id)) return;
    enCurso.current.add(regla.id);
    setAlternando((prev) => new Set(prev).add(regla.id));
    try {
      const r = await pedirJson<{ ok: boolean }>(
        "/api/whatsapp/reglas",
        "PATCH",
        { id: regla.id, enabled: !regla.enabled },
        regla.enabled ? "No se pudo pausar. Vuelve a intentarlo." : "No se pudo activar. Vuelve a intentarlo."
      );
      if (!r.ok) {
        avisar(r.mensaje, "error");
        return;
      }
      setReglas((prev) => prev.map((x) => (x.id === regla.id ? { ...x, enabled: !regla.enabled } : x)));
      avisar(!regla.enabled ? `Activada: ${regla.name}` : `Pausada: ${regla.name}`, "info");
    } finally {
      enCurso.current.delete(regla.id);
      setAlternando((prev) => {
        const siguen = new Set(prev);
        siguen.delete(regla.id);
        return siguen;
      });
    }
  }

  const problemaNuevaDatos = problemaDeDatos(nueva, true);
  // F3: dos reglas el mismo día son dos mensajes para la misma persona. No se impide (puede ser a propósito).
  const mismoDia = reglas.find((r) => r.kind === "fecha_conmemorativa" && r.enabled && r.day === nueva.dia && r.month === nueva.mes);
  const problemaNuevaMensaje = problemaDelMensaje(nueva.texto, "fecha_conmemorativa");

  async function crearFecha(e: React.FormEvent) {
    e.preventDefault();
    if (problemaNuevaDatos || problemaNuevaMensaje || creando.current) return;
    creando.current = true;
    setGuardando(true);
    try {
      const nombre = nueva.nombre.trim();
      const r = await pedirJson<{ ok: boolean }>(
        "/api/whatsapp/reglas",
        "POST",
        {
          kind: "fecha_conmemorativa",
          name: nombre,
          month: nueva.mes,
          day: nueva.dia,
          sendHour: nueva.hora,
          messageTemplate: nueva.texto.trim(),
          enabled: true
        },
        "No se pudo guardar la fecha. Vuelve a intentarlo."
      );
      if (!r.ok) {
        // Sin respuesta (tardó o se cayó la señal) no se sabe si se guardó: se relee la lista. Si ya está,
        // se da por guardada y el formulario se limpia, para no volver a mandarla (U3).
        if (r.status === 0) {
          const lista = await cargarReglas();
          const yaEsta = lista?.some(
            (x) =>
              x.kind === "fecha_conmemorativa" &&
              x.name.trim() === nombre &&
              x.day === nueva.dia &&
              x.month === nueva.mes &&
              x.sendHour === nueva.hora
          );
          if (yaEsta) {
            avisar(`Sí quedó guardada: ${nombre}, el ${nueva.dia} de ${nombreDelMes(nueva.mes)} a las ${nueva.hora}:00 h.`, "exito");
            setNueva(NUEVA_FECHA);
            return;
          }
        }
        avisar(r.mensaje, "error");
        return;
      }
      avisar(`Fecha agregada: ${nombre}, el ${nueva.dia} de ${nombreDelMes(nueva.mes)} a las ${nueva.hora}:00 h.`, "exito");
      setNueva(NUEVA_FECHA);
      await cargarReglas();
    } finally {
      creando.current = false;
      setGuardando(false);
    }
  }

  const tipoEnEdicion = enEdicion ? tipoDeRegla(enEdicion.kind) : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-7 bg-white rounded-3xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-3 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Bell size={18} className="text-indigo-600 shrink-0" aria-hidden="true" />
            <h2 className="font-black text-base text-gray-900">Mensajes automáticos (hora de Jalisco)</h2>
          </div>
          <button
            type="button"
            onClick={() => void actualizar()}
            disabled={actualizando}
            className="shrink-0 min-h-[44px] px-3 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={14} className={actualizando ? "animate-spin" : ""} aria-hidden="true" /> Actualizar
          </button>
        </div>
        <p className="text-xs text-gray-500">
          Se revisan cada minuto y salen sin repetir: los cumpleaños y las fechas, una vez al año por persona.
        </p>

        {reglas.length === 0 ? (
          <p className="text-sm text-gray-500 py-8 text-center">Todavía no hay mensajes automáticos.</p>
        ) : (
          <div className="space-y-3">
            {reglas.map((r) => {
              const tipo = tipoDeRegla(r.kind);
              // Guardada antes de que se revisaran los marcadores («{nombre}»): el motor no la manda así (T6).
              const conError = tipo !== null && !revisarMarcadores(r.messageTemplate, tipo).ok;
              return (
                <div key={r.id} className="p-4 rounded-2xl border border-gray-200 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-extrabold text-sm text-gray-900 break-words">{r.name}</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                        {ETIQUETA_TIPO_REGLA[r.kind] ?? r.kind}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          r.municipalityId ? "bg-sky-50 text-sky-800" : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {ambitoDe(r)}
                      </span>
                    </div>
                    <p className="text-[11px] text-gray-500">{cuandoSale(r)}</p>
                    <p className="text-xs text-gray-600 whitespace-pre-wrap break-words">{r.messageTemplate}</p>
                    {conError && (
                      <p className="text-[11px] font-bold text-rose-800">
                        {r.puedeEditar
                          ? "Mensaje con un error: no sale hasta que lo corrijas con «Editar»."
                          : "Mensaje con un error: no sale hasta que la administración estatal lo corrija."}
                      </p>
                    )}
                    {/* La administración municipal solo ve las suyas y las estatales; lo que no cambia, lo maneja el estado. */}
                    {!r.puedeEditar && <p className="text-[11px] font-bold text-gray-500">La maneja la administración estatal</p>}
                  </div>
                  <div className="flex flex-wrap gap-2 shrink-0">
                    {r.puedeEditar && tipo && (
                      <button
                        type="button"
                        onClick={() => setEnEdicion(r)}
                        className="min-h-[44px] px-4 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-xs font-extrabold text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Pencil size={14} aria-hidden="true" /> Editar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void alternar(r)}
                      disabled={!r.puedeEditar || alternando.has(r.id)}
                      aria-pressed={r.enabled}
                      title={r.puedeEditar ? (r.enabled ? "Tócalo para pausarla" : "Tócalo para activarla") : undefined}
                      className={`min-h-[44px] px-4 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                        r.enabled ? "bg-emerald-600 text-white hover:bg-emerald-700" : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      {alternando.has(r.id) && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                      {r.enabled ? "Activa" : "Pausada"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {puedeCrearReglas ? (
        <form onSubmit={crearFecha} className="lg:col-span-5 bg-white rounded-3xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-4 min-w-0">
          <h2 className="font-black text-base text-gray-900">Agregar fecha conmemorativa</h2>
          <div>
            <label htmlFor="regla-nombre" className="block text-xs font-bold text-gray-700 mb-1">
              Nombre de la fecha *
            </label>
            <input
              id="regla-nombre"
              name="name"
              required
              maxLength={120}
              value={nueva.nombre}
              onChange={(e) => setNueva({ ...nueva, nombre: e.target.value })}
              placeholder="Ej. Día del Maestro"
              className={campo}
            />
          </div>
          <SelectorDeFecha idBase="regla-nueva" dia={nueva.dia} mes={nueva.mes} onCambio={(dia, mes) => setNueva({ ...nueva, dia, mes })} />
          {mismoDia && (
            <p className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-bold text-amber-900">
              Ese día ya sale «{mismoDia.name}» ({ambitoDe(mismoDia)}): a quien le toquen las dos le llegarían dos mensajes.
            </p>
          )}
          <SelectorDeHora id="regla-hora" valor={nueva.hora} onCambio={(hora) => setNueva({ ...nueva, hora })} />
          <EditorDeMensaje
            id="regla-texto"
            etiqueta="Mensaje *"
            tipo="fecha_conmemorativa"
            filas={3}
            valor={nueva.texto}
            onCambio={(texto) => setNueva({ ...nueva, texto })}
          />
          {problemaNuevaDatos && nueva.nombre.trim() !== "" && <p className="text-xs font-bold text-amber-800">{problemaNuevaDatos}</p>}
          <button
            type="submit"
            disabled={guardando || problemaNuevaDatos !== null || problemaNuevaMensaje !== null}
            className="w-full min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {guardando && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
            {guardando ? "Guardando…" : "Agregar fecha automática"}
          </button>
        </form>
      ) : (
        <div className="lg:col-span-5 bg-white rounded-3xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-2 min-w-0">
          <h2 className="font-black text-base text-gray-900">Agregar fecha conmemorativa</h2>
          <p className="text-sm text-gray-600">
            Todavía no tienes municipio. Pide a la administración estatal que te asigne uno y aquí podrás agregar las fechas de tu municipio.
          </p>
        </div>
      )}

      {enEdicion && tipoEnEdicion && (
        <EditarRegla
          key={enEdicion.id}
          regla={enEdicion}
          tipo={tipoEnEdicion}
          onCerrar={cerrarEdicion}
          onGuardada={() => {
            setEnEdicion(null);
            void cargarReglas();
          }}
        />
      )}
    </div>
  );
}
