"use client";

import { useRef, type ReactNode } from "react";

import { MARCADORES_POR_TIPO, revisarMarcadores, vistaPrevia, vistaPreviaSinDatos, type TipoDeMensaje } from "@/lib/whatsapp-dominio";

/** Lo mismo que aceptan las rutas de campañas y reglas (`messageTemplate`, de 5 a 1,800 letras). */
export const LARGO_MAXIMO_DEL_MENSAJE = 1800;
const LARGO_MINIMO_DEL_MENSAJE = 5;

/**
 * Lo que impide guardar un mensaje, en palabras de todos los días, o `null` si está listo. Revisa lo mismo
 * que el servidor (largo y marcadores con `revisarMarcadores`), así el botón de guardar no se ofrece de balde.
 */
export function problemaDelMensaje(texto: string, tipo: TipoDeMensaje): string | null {
  const limpio = texto.trim();
  if (limpio.length < LARGO_MINIMO_DEL_MENSAJE) return "Escribe el mensaje (al menos 5 letras).";
  if (limpio.length > LARGO_MAXIMO_DEL_MENSAJE) return "El mensaje es muy largo: caben hasta 1,800 letras.";
  const revision = revisarMarcadores(limpio, tipo);
  return revision.ok ? null : revision.error;
}

/** «Si no tiene colonia registrada, le llega así:» según los datos que le faltarían. */
export function siLeFalta(faltan: ReadonlyArray<"colonia" | "municipio">): string {
  if (faltan.length > 1) return "Si no tiene colonia ni municipio registrados, le llega así:";
  return faltan[0] === "municipio" ? "Si no tiene municipio registrado, le llega así:" : "Si no tiene colonia registrada, le llega así:";
}

/** Un globo de mensaje como lo ve la persona en su WhatsApp. */
export function GloboDeMensaje({ children }: { children: ReactNode }) {
  return (
    <div className="mt-1 rounded-2xl rounded-tl-sm bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-gray-900 whitespace-pre-wrap break-words">
      {children}
    </div>
  );
}

/**
 * Cuadro para escribir un mensaje automático o de campaña (F4, N1, F5): botones con los datos de la persona
 * que sirven en ese tipo de mensaje (`MARCADORES_POR_TIPO`, la misma lista que revisa el servidor), que los
 * ponen donde está el cursor; debajo, cómo le llega a una persona de ejemplo, y en rojo lo que está mal escrito.
 */
export function EditorDeMensaje({
  id,
  etiqueta,
  tipo,
  valor,
  onCambio,
  filas = 4,
  nota
}: {
  id: string;
  etiqueta: string;
  tipo: TipoDeMensaje;
  valor: string;
  onCambio: (texto: string) => void;
  filas?: number;
  /** Una línea más debajo de la vista previa (p. ej. «Lo que ya salió no cambia»). */
  nota?: ReactNode;
}) {
  const cuadro = useRef<HTMLTextAreaElement>(null);
  // Dónde quedó el cursor la última vez: al tocar un botón el cuadro puede perder el foco.
  const cursor = useRef<{ inicio: number; fin: number } | null>(null);

  const problema = problemaDelMensaje(valor, tipo);
  const vacio = valor.trim().length === 0;
  const idProblema = `${id}-problema`;

  function recordarCursor() {
    const t = cuadro.current;
    if (t) cursor.current = { inicio: t.selectionStart, fin: t.selectionEnd };
  }

  function insertar(clave: string) {
    const t = cuadro.current;
    const conFoco = Boolean(t && typeof document !== "undefined" && document.activeElement === t);
    const pos = conFoco && t ? { inicio: t.selectionStart, fin: t.selectionEnd } : cursor.current ?? { inicio: valor.length, fin: valor.length };
    const inicio = Math.min(Math.max(pos.inicio, 0), valor.length);
    const fin = Math.min(Math.max(pos.fin, inicio), valor.length);
    const antes = valor.slice(0, inicio);
    const despues = valor.slice(fin);
    // Un espacio para que no quede pegado a la palabra de junto («Hola{{nombre}}»).
    const espacioAntes = antes && !/[\s¡¿("«“]$/.test(antes) ? " " : "";
    const espacioDespues = despues && /^[\p{L}\p{N}]/u.test(despues) ? " " : "";
    const conMarcador = `${antes}${espacioAntes}{{${clave}}}`;
    onCambio(`${conMarcador}${espacioDespues}${despues}`);
    const nueva = conMarcador.length;
    cursor.current = { inicio: nueva, fin: nueva };
    // Solo se devuelve el cursor si se estaba escribiendo: así el teclado del teléfono no salta solo.
    if (conFoco) {
      window.requestAnimationFrame(() => cuadro.current?.setSelectionRange(nueva, nueva));
    }
  }

  const marcadores = MARCADORES_POR_TIPO[tipo];
  // Mucha gente no tiene colonia registrada («Por identificar»): se enseña cómo le queda la frase (U4).
  const sinDatos = vacio || problema ? null : vistaPreviaSinDatos(valor, tipo);

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-xs font-bold text-gray-700">
        {etiqueta}
      </label>
      <textarea
        id={id}
        ref={cuadro}
        name="messageTemplate"
        rows={filas}
        required
        maxLength={LARGO_MAXIMO_DEL_MENSAJE}
        value={valor}
        onChange={(e) => {
          onCambio(e.target.value);
          cursor.current = { inicio: e.target.selectionStart, fin: e.target.selectionEnd };
        }}
        onSelect={recordarCursor}
        onBlur={recordarCursor}
        aria-invalid={problema !== null && !vacio}
        aria-describedby={idProblema}
        className="w-full p-3 rounded-xl border border-gray-200 text-base text-gray-900 resize-y focus:outline-none focus:ring-2 focus:ring-emerald-500"
      />

      <div>
        <p className="text-[11px] font-semibold text-gray-600">Toca un dato para ponerlo donde está el cursor; a cada persona le llega con el suyo:</p>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {marcadores.map((m) => (
            <button
              key={m.clave}
              type="button"
              // Sin robar el foco: si el teclado estaba abierto, se queda abierto.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertar(m.clave)}
              aria-label={`Poner ${m.etiqueta.toLowerCase()} en el mensaje`}
              className="min-h-[44px] px-3 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-extrabold cursor-pointer"
            >
              + {m.etiqueta}
            </button>
          ))}
        </div>
      </div>

      {problema && !vacio ? (
        <p id={idProblema} role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-bold text-rose-800">
          {problema}
        </p>
      ) : (
        <p id={idProblema} className="sr-only">
          {problema ?? "El mensaje está bien escrito."}
        </p>
      )}

      <div>
        <p className="text-xs font-bold text-gray-700">Así le llegará (ejemplo):</p>
        <GloboDeMensaje>{vacio ? <span className="text-gray-500">Aquí verás el mensaje.</span> : vistaPrevia(valor, tipo)}</GloboDeMensaje>
        <p className="mt-1 text-[11px] text-gray-500">Con datos de ejemplo; a cada quien le llega con su nombre y sus datos.</p>
        {sinDatos && (
          <div className="mt-2">
            <p className="text-xs font-bold text-amber-900">{siLeFalta(sinDatos.faltan)}</p>
            <GloboDeMensaje>{sinDatos.texto}</GloboDeMensaje>
          </div>
        )}
        {nota && <p className="mt-1 text-[11px] font-bold text-amber-800">{nota}</p>}
      </div>
    </div>
  );
}
