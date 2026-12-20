"use client";

import { useEffect, useState } from "react";
import { Bell, CheckCircle, Link2, MessageCircle, Unlink } from "lucide-react";

import { avisar } from "@/lib/avisos";
import { PREFERENCIAS_ALERTA_POR_OMISION, type PreferenciasAlertas } from "@/lib/whatsapp-dominio";

type EstadoVinculacion = {
  vinculado: boolean;
  verificadoEn: string | null;
  preferencias: PreferenciasAlertas;
  botConectado: boolean;
  numeroBot: string | null;
};

/**
 * Tarjeta «Mi WhatsApp y alertas» dentro de `/perfil` → Seguridad.
 * Permite a cualquier integrante vincular su WhatsApp con un código temporal de 6 dígitos
 * (para registrar ciudadanos, incidencias o consultar su agenda por chat) y elegir qué alertas recibir.
 */
export function MiWhatsappPerfil() {
  const [estado, setEstado] = useState<EstadoVinculacion | null>(null);
  const [prefs, setPrefs] = useState<PreferenciasAlertas>(PREFERENCIAS_ALERTA_POR_OMISION);
  const [codigo, setCodigo] = useState<{ codigo: string; expiraEn: string; enlaceWhatsapp: string | null } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function cargar() {
    const r = await fetch("/api/whatsapp/vincular");
    if (!r.ok) return;
    const d = (await r.json()) as EstadoVinculacion;
    setEstado(d);
    setPrefs(d.preferencias);
  }

  useEffect(() => {
    void cargar();
  }, []);

  async function generarCodigo() {
    setOcupado(true);
    try {
      const r = await fetch("/api/whatsapp/vincular", { method: "POST" });
      if (!r.ok) {
        avisar("No se pudo generar el código.", "error");
        return;
      }
      const d = (await r.json()) as { codigo: string; expiraEn: string; enlaceWhatsapp: string | null };
      setCodigo(d);
      avisar("Código generado (válido 10 minutos).", "exito");
    } finally {
      setOcupado(false);
    }
  }

  async function desvincular() {
    setOcupado(true);
    try {
      const r = await fetch("/api/whatsapp/vincular", { method: "DELETE" });
      if (r.ok) {
        setCodigo(null);
        avisar("Tu WhatsApp quedó desvinculado.", "info");
        await cargar();
      }
    } finally {
      setOcupado(false);
    }
  }

  async function guardarPreferencias(e: React.FormEvent) {
    e.preventDefault();
    setOcupado(true);
    try {
      const r = await fetch("/api/whatsapp/vincular", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefs)
      });
      if (r.ok) avisar("Preferencias de alertas guardadas.", "exito");
      else avisar("No se pudieron guardar tus preferencias.", "error");
    } finally {
      setOcupado(false);
    }
  }

  const toggle = (campo: keyof Omit<PreferenciasAlertas, "silencioInicio" | "silencioFin">) => {
    setPrefs((prev) => ({ ...prev, [campo]: !prev[campo] }));
  };

  return (
    <div className="bg-white p-6 rounded-3xl border border-gray-200 shadow-sm space-y-5 md:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-black text-base text-gray-900 flex items-center gap-2">
            <MessageCircle size={18} className="text-emerald-600" aria-hidden="true" />
            <span>Mi WhatsApp y alertas</span>
          </h3>
          <p className="text-xs text-gray-500 mt-0.5">
            Vincula tu WhatsApp para dictar ciudadanos, reportar incidencias, consultar tu agenda y recibir avisos automáticos.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${
            estado?.vinculado
              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
              : "bg-gray-100 text-gray-600 border-gray-200"
          }`}
        >
          {estado?.vinculado ? <CheckCircle size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
          {estado?.vinculado ? "WhatsApp vinculado" : "Sin vincular"}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={ocupado}
          onClick={generarCodigo}
          className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Link2 size={15} aria-hidden="true" />
          {estado?.vinculado ? "Cambiar número vinculado" : "Generar código de vinculación"}
        </button>

        {estado?.vinculado && (
          <button
            type="button"
            disabled={ocupado}
            onClick={desvincular}
            className="min-h-[44px] px-4 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Unlink size={15} aria-hidden="true" /> Desvincular
          </button>
        )}
      </div>

      {codigo && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
          <p className="text-xs font-bold text-emerald-950">
            Envía exactamente este mensaje al WhatsApp de Jalisco OS (expira en 10 minutos):
          </p>
          <p className="font-mono text-lg font-black tracking-wider text-emerald-900 bg-white px-3 py-2 rounded-xl border border-emerald-200 inline-block">
            VINCULAR {codigo.codigo}
          </p>
          {codigo.enlaceWhatsapp && (
            <div>
              <a
                href={codigo.enlaceWhatsapp}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-extrabold"
              >
                <MessageCircle size={15} aria-hidden="true" /> Abrir en WhatsApp con el código listo
              </a>
            </div>
          )}
        </div>
      )}

      <form onSubmit={guardarPreferencias} className="pt-4 border-t border-gray-100 space-y-3">
        <fieldset className="space-y-2">
          <legend className="text-xs font-black uppercase text-gray-700 flex items-center gap-1.5 mb-2">
            <Bell size={14} className="text-indigo-600" aria-hidden="true" /> Qué alertas quiero recibir por WhatsApp
          </legend>

          {(
            [
              ["agendaDiaria", "Resumen matutino de mi Agenda (vencidas y próximas 24 h)"],
              ["incidenciasPorAceptar", "Avisos de campo «por aceptar» de mi equipo"],
              ["emergencias", "Emergencias en territorio (incluso en horario silencioso)"],
              ["solicitudesBrigada", "Nuevas solicitudes para unirse a mi brigada"],
              ["stockBajo", "Artículos «por agotarse» en Logística"]
            ] as const
          ).map(([clave, etiqueta]) => (
            <div key={clave} className="flex items-center gap-2.5">
              <input
                id={`wa-pref-${clave}`}
                name={clave}
                type="checkbox"
                checked={prefs[clave]}
                onChange={() => toggle(clave)}
                className="w-5 h-5 accent-emerald-600"
              />
              <label htmlFor={`wa-pref-${clave}`} className="text-xs font-semibold text-gray-800">
                {etiqueta}
              </label>
            </div>
          ))}
        </fieldset>

        <div className="flex flex-wrap items-end gap-3 pt-1">
          <div>
            <label htmlFor="wa-silencio-inicio" className="block text-[11px] font-bold text-gray-600 mb-1">
              No molestar desde (hora)
            </label>
            <input
              id="wa-silencio-inicio"
              name="silencioInicio"
              type="text"
              inputMode="numeric"
              value={String(prefs.silencioInicio)}
              onChange={(e) => {
                const n = Number(e.target.value.replace(/\D/g, ""));
                if (n >= 0 && n <= 23) setPrefs((p) => ({ ...p, silencioInicio: n }));
              }}
              className="w-24 min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
            />
          </div>
          <div>
            <label htmlFor="wa-silencio-fin" className="block text-[11px] font-bold text-gray-600 mb-1">
              Hasta las (hora)
            </label>
            <input
              id="wa-silencio-fin"
              name="silencioFin"
              type="text"
              inputMode="numeric"
              value={String(prefs.silencioFin)}
              onChange={(e) => {
                const n = Number(e.target.value.replace(/\D/g, ""));
                if (n >= 0 && n <= 23) setPrefs((p) => ({ ...p, silencioFin: n }));
              }}
              className="w-24 min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={ocupado}
            className="min-h-[44px] px-5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
          >
            Guardar alertas
          </button>
        </div>
      </form>
    </div>
  );
}
