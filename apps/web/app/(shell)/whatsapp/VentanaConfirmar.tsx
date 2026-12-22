"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { HojaInferior } from "@/components/HojaInferior";

/**
 * Pregunta antes de algo que no tiene vuelta (aprobar una campaña para miles, cancelarla): F5. Usa la hoja de
 * siempre (`HojaInferior`, `z-[110]`). En el teléfono «Volver» queda abajo, junto al pulgar, y el «Sí» arriba.
 */
export function VentanaConfirmar({
  abierta,
  titulo,
  subtitulo,
  textoSi,
  peligro = false,
  ocupado = false,
  onSi,
  onVolver,
  children
}: {
  abierta: boolean;
  titulo: string;
  subtitulo?: string | undefined;
  textoSi: string;
  /** Rojo para lo que no se puede deshacer (cancelar); verde para enviar. */
  peligro?: boolean;
  ocupado?: boolean;
  onSi: () => void;
  onVolver: () => void;
  children: ReactNode;
}) {
  return (
    <HojaInferior
      abierta={abierta}
      titulo={titulo}
      subtitulo={subtitulo}
      onCerrar={onVolver}
      ocupado={ocupado}
      pie={
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <button
            type="button"
            onClick={onVolver}
            disabled={ocupado}
            className="min-h-[48px] px-5 rounded-2xl border border-gray-300 bg-white hover:bg-gray-50 text-gray-800 text-sm font-extrabold cursor-pointer disabled:opacity-60"
          >
            Volver
          </button>
          <button
            type="button"
            onClick={onSi}
            disabled={ocupado}
            className={`min-h-[48px] px-5 rounded-2xl text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 ${
              peligro ? "bg-rose-600 hover:bg-rose-700" : "bg-emerald-600 hover:bg-emerald-700"
            }`}
          >
            {ocupado && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
            {textoSi}
          </button>
        </div>
      }
    >
      {children}
    </HojaInferior>
  );
}
