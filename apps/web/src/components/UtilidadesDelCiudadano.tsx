"use client";

import { CheckCircle2, FileSpreadsheet, Package, Plus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { nuevaClave } from "@/lib/cola-de-envios";
import {
  ESTADOS_UTILIDAD,
  ETIQUETA_ESTADO_UTILIDAD,
  SUGERENCIAS_DE_UTILIDAD,
  type EstadoUtilidad,
  type UtilidadDelCiudadano
} from "@/lib/utilidades-ciudadano";

const fecha = (iso: string) =>
  new Date(iso).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "America/Mexico_City"
  });

const pesos = (n: number) => `$${n.toLocaleString("es-MX")}`;

const ESTILO_ESTADO: Record<EstadoUtilidad, string> = {
  entregado: "bg-emerald-100 text-emerald-800",
  liquidado: "bg-blue-100 text-blue-800",
  parcial: "bg-amber-100 text-amber-800",
  pendiente: "bg-slate-100 text-slate-700"
};

/**
 * «Utilidades y apoyos» en la ficha del ciudadano: muestra tinacos, calentadores, despensas o
 * cualquier otro objeto asignado (manualmente o desde un Excel) y permite registrar nuevos objetos
 * o actualizar su entrega.
 */
export function UtilidadesDelCiudadano({
  contactoId,
  puedeRegistrar,
  avisar
}: {
  contactoId: string;
  puedeRegistrar: boolean;
  avisar: (tipo: "success" | "error", msg: string) => void;
}) {
  const [utilidades, setUtilidades] = useState<UtilidadDelCiudadano[] | null>(null);
  const [sugerencias, setSugerencias] = useState<string[]>([...SUGERENCIAS_DE_UTILIDAD]);
  const [error, setError] = useState(false);
  const [abierto, setAbierto] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [actualizandoId, setActualizandoId] = useState<string | null>(null);

  const [itemName, setItemName] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [folio, setFolio] = useState("");
  const [requestedAt, setRequestedAt] = useState("");
  const [totalCost, setTotalCost] = useState("");
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [deliveryStatus, setDeliveryStatus] = useState<EstadoUtilidad>("pendiente");
  const [notes, setNotes] = useState("");
  const claveAlta = useRef<string>(nuevaClave());

  const cargar = useCallback(async () => {
    try {
      const res = await fetch(`/api/crm/contacts/${encodeURIComponent(contactoId)}/utilidades`);
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { utilidades?: UtilidadDelCiudadano[]; sugerencias?: string[] };
      setUtilidades(data.utilidades ?? []);
      if (data.sugerencias && data.sugerencias.length > 0) setSugerencias(data.sugerencias);
      setError(false);
    } catch {
      setError(true);
    }
  }, [contactoId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  function limpiarFormulario() {
    setItemName("");
    setQuantity("1");
    setFolio("");
    setRequestedAt("");
    setTotalCost("");
    setAdvanceAmount("");
    setDeliveryStatus("pendiente");
    setNotes("");
    claveAlta.current = nuevaClave();
  }

  async function guardarNueva(e: React.FormEvent) {
    e.preventDefault();
    if (!itemName.trim()) return;
    setGuardando(true);
    try {
      const res = await fetch(`/api/crm/contacts/${encodeURIComponent(contactoId)}/utilidades`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemName: itemName.trim(),
          quantity: quantity.trim() ? Number(quantity) : null,
          folio: folio.trim() || null,
          requestedAt: requestedAt.trim() || null,
          totalCost: totalCost.trim() ? Number(totalCost) : null,
          advanceAmount: advanceAmount.trim() ? Number(advanceAmount) : null,
          deliveryStatus,
          notes: notes.trim() || null,
          clientRequestId: claveAlta.current
        })
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        avisar("error", data.message ?? "No se pudo registrar la utilidad.");
        return;
      }
      limpiarFormulario();
      setAbierto(false);
      avisar("success", "Utilidad registrada en la ficha.");
      await cargar();
    } catch {
      avisar("error", "Error de conexión al guardar la utilidad.");
    } finally {
      setGuardando(false);
    }
  }

  async function cambiarEstado(utilityId: string, nuevoEstado: EstadoUtilidad) {
    setActualizandoId(utilityId);
    try {
      const res = await fetch(
        `/api/crm/contacts/${encodeURIComponent(contactoId)}/utilidades/${encodeURIComponent(utilityId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deliveryStatus: nuevoEstado })
        }
      );
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        avisar("error", data.message ?? "No se pudo actualizar el estado.");
        return;
      }
      avisar("success", `Estado actualizado a «${ETIQUETA_ESTADO_UTILIDAD[nuevoEstado]}».`);
      await cargar();
    } catch {
      avisar("error", "Error de conexión al actualizar la utilidad.");
    } finally {
      setActualizandoId(null);
    }
  }

  return (
    <section
      aria-labelledby="utilidades-del-ciudadano"
      className="bg-white p-5 sm:p-6 rounded-3xl border border-gray-200 shadow-sm space-y-4"
    >
      <div className="flex items-center justify-between gap-3 border-b border-gray-100 pb-3 flex-wrap">
        <h3
          id="utilidades-del-ciudadano"
          className="font-extrabold text-sm text-gray-900 uppercase tracking-wider flex items-center gap-2"
        >
          <Package size={18} className="text-emerald-600" aria-hidden="true" />
          Utilidades y apoyos {utilidades ? `(${utilidades.length})` : ""}
        </h3>
        {puedeRegistrar && (
          <button
            type="button"
            onClick={() => {
              if (!abierto) claveAlta.current = nuevaClave();
              setAbierto((v) => !v);
            }}
            className="min-h-[44px] px-3.5 rounded-xl bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-xs font-extrabold text-emerald-900 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {abierto ? <X size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
            {abierto ? "Cerrar" : "Registrar utilidad"}
          </button>
        )}
      </div>

      {abierto && puedeRegistrar && (
        <form onSubmit={guardarNueva} className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-800">
              Objeto o apoyo
              <input
                type="text"
                required
                maxLength={300}
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="Ej. Tinaco, Calentador solar, Despensa o cualquier otro objeto"
                className="mt-1 block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
              />
            </label>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {sugerencias.slice(0, 8).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setItemName(s)}
                  className="min-h-[36px] px-2.5 rounded-lg border border-emerald-200 bg-white hover:bg-emerald-50 text-xs font-bold text-emerald-900 cursor-pointer"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block text-xs font-bold text-slate-800">
              Cantidad
              <input
                type="number"
                min={1}
                step={1}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="mt-1 block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
              />
            </label>
            <label className="block text-xs font-bold text-slate-800">
              Estado
              <select
                value={deliveryStatus}
                onChange={(e) => setDeliveryStatus(e.target.value as EstadoUtilidad)}
                className="mt-1 block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
              >
                {ESTADOS_UTILIDAD.map((e) => (
                  <option key={e} value={e}>
                    {ETIQUETA_ESTADO_UTILIDAD[e]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-bold text-slate-800">
              Folio <span className="font-normal text-slate-500">(opcional)</span>
              <input
                type="text"
                maxLength={60}
                value={folio}
                onChange={(e) => setFolio(e.target.value)}
                placeholder="Ej. 71"
                className="mt-1 block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block text-xs font-bold text-slate-800">
              Costo total <span className="font-normal text-slate-500">(opcional)</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={totalCost}
                onChange={(e) => setTotalCost(e.target.value)}
                placeholder="Ej. 1500"
                className="mt-1 block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
              />
            </label>
            <label className="block text-xs font-bold text-slate-800">
              Anticipo <span className="font-normal text-slate-500">(opcional)</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={advanceAmount}
                onChange={(e) => setAdvanceAmount(e.target.value)}
                placeholder="Ej. 750"
                className="mt-1 block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
              />
            </label>
            <label className="block text-xs font-bold text-slate-800">
              Fecha del pedido <span className="font-normal text-slate-500">(opcional)</span>
              <input
                type="date"
                value={requestedAt}
                onChange={(e) => setRequestedAt(e.target.value)}
                className="mt-1 block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
              />
            </label>
          </div>

          <label className="block text-xs font-bold text-slate-800">
            Observaciones <span className="font-normal text-slate-500">(opcional)</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej. Entrega a domicilio, pagó en transferencia…"
              className="mt-1 block w-full rounded-xl border border-slate-300 bg-white p-3 text-sm font-medium text-slate-900"
            />
          </label>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                limpiarFormulario();
                setAbierto(false);
              }}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={guardando || !itemName.trim()}
              className="min-h-[44px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {guardando ? "Guardando…" : "Guardar utilidad"}
            </button>
          </div>
        </form>
      )}

      {error ? (
        <p className="text-sm text-gray-600">No se pudieron leer las utilidades. Vuelve a abrir la ficha en un momento.</p>
      ) : utilidades === null ? (
        <p className="text-sm text-gray-500">Cargando…</p>
      ) : utilidades.length === 0 ? (
        <p className="text-sm text-gray-600">
          Todavía no tiene utilidades ni apoyos registrados. Aquí aparecen los tinacos y cualquier otro objeto que reciba o solicite.
        </p>
      ) : (
        <ul className="space-y-2.5">
          {utilidades.map((u) => (
            <li key={u.id} className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-extrabold text-gray-900 break-words">
                    {u.itemName}
                    {u.quantity && u.quantity > 1 ? ` × ${u.quantity}` : ""}
                  </p>
                  <p className="text-xs text-gray-600 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                    {u.folio && <span>Folio {u.folio}</span>}
                    {u.totalCost !== null && <span>Costo {pesos(u.totalCost)}</span>}
                    {u.advanceAmount !== null && <span>Anticipo {pesos(u.advanceAmount)}</span>}
                    {u.requestedAt && <span>Pedido: {fecha(u.requestedAt)}</span>}
                  </p>
                </div>
                <span className={`shrink-0 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${ESTILO_ESTADO[u.deliveryStatus]}`}>
                  {ETIQUETA_ESTADO_UTILIDAD[u.deliveryStatus]}
                </span>
              </div>

              {u.notes && (
                <p className="text-xs text-gray-700 bg-white rounded-xl border border-gray-100 px-3 py-2 whitespace-pre-wrap break-words">
                  {u.notes}
                </p>
              )}

              <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-gray-500">
                <span className="inline-flex items-center gap-1">
                  {u.source === "importacion" && <FileSpreadsheet size={12} className="text-emerald-600" aria-hidden="true" />}
                  {u.source === "importacion"
                    ? `Excel${u.sourceSheet ? ` (${u.sourceSheet})` : ""}`
                    : `Registró ${u.createdByName}`}{" "}
                  · {fecha(u.createdAt)}
                </span>

                {puedeRegistrar && u.deliveryStatus !== "entregado" && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {u.deliveryStatus !== "liquidado" && (
                      <button
                        type="button"
                        disabled={actualizandoId === u.id}
                        onClick={() => void cambiarEstado(u.id, "liquidado")}
                        className="min-h-[36px] px-2.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-bold text-blue-800 cursor-pointer disabled:opacity-50"
                      >
                        Marcar liquidado
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={actualizandoId === u.id}
                      onClick={() => void cambiarEstado(u.id, "entregado")}
                      className="min-h-[36px] px-2.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs font-bold text-emerald-800 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 size={12} aria-hidden="true" /> Marcar entregado
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
