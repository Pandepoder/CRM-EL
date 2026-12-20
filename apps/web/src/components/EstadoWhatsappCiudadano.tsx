"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { MessageCircle, Send } from "lucide-react";

import { avisar } from "@/lib/avisos";

type EstadoContactoWa = {
  optIn: boolean;
  dioBaja: boolean;
  ultimaInteraccion: string | null;
  conversationId: string | null;
  unreadCount: number;
};

/**
 * Insignia de estado WhatsApp y envío rápido desde la ficha del ciudadano (`/crm/contacts/[id]`).
 */
export function EstadoWhatsappCiudadano({
  contactId,
  tieneTelefono,
  puedeEnviarDesdePanel
}: {
  contactId: string;
  tieneTelefono: boolean;
  puedeEnviarDesdePanel: boolean;
}) {
  const [estado, setEstado] = useState<EstadoContactoWa | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let activo = true;
    fetch(`/api/whatsapp/contacto/${contactId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: EstadoContactoWa | null) => {
        if (activo && d) setEstado(d);
      })
      .catch(() => {});
    return () => {
      activo = false;
    };
  }, [contactId]);

  if (!tieneTelefono && !estado?.conversationId) return null;

  async function enviarRapido(e: React.FormEvent) {
    e.preventDefault();
    if (!texto.trim() || enviando) return;
    setEnviando(true);
    try {
      const r = await fetch("/api/whatsapp/mensajes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactId, texto: texto.trim(), clientRequestId: crypto.randomUUID() })
      });
      const d = (await r.json()) as { conversationId?: string; message?: string };
      if (!r.ok) {
        avisar(d.message || "No se pudo enviar el mensaje.", "error");
        return;
      }
      setTexto("");
      setAbierto(false);
      if (d.conversationId) {
        setEstado((prev) => (prev ? { ...prev, conversationId: d.conversationId! } : prev));
      }
      avisar("Mensaje enviado a la cola de WhatsApp.", "exito");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="rounded-3xl border border-emerald-200/80 bg-emerald-50/40 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MessageCircle size={16} className="text-emerald-700" aria-hidden="true" />
          <span className="text-xs font-extrabold text-emerald-950">WhatsApp del sistema</span>
          {estado?.dioBaja ? (
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800">
              Pidió baja (BAJA)
            </span>
          ) : estado?.optIn ? (
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
              Autorizado
            </span>
          ) : (
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-white text-gray-600 border border-gray-200">
              Sin historial aún
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {puedeEnviarDesdePanel && estado?.conversationId && (
            <Link
              href={`/whatsapp?conv=${estado.conversationId}`}
              className="min-h-[40px] px-3 rounded-xl bg-white border border-emerald-200 text-emerald-900 text-xs font-extrabold inline-flex items-center"
            >
              Ver conversación
            </Link>
          )}
          {puedeEnviarDesdePanel && tieneTelefono && !estado?.dioBaja && (
            <button
              type="button"
              onClick={() => setAbierto((v) => !v)}
              className="min-h-[40px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Send size={13} aria-hidden="true" /> Enviar desde bot
            </button>
          )}
        </div>
      </div>

      {abierto && (
        <form onSubmit={enviarRapido} className="flex flex-col sm:flex-row gap-2">
          <label htmlFor="wa-ficha-msg" className="sr-only">
            Mensaje de WhatsApp
          </label>
          <input
            id="wa-ficha-msg"
            name="texto"
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            placeholder="Escribe el aviso o saludo a enviar…"
            className="flex-1 min-h-[44px] px-3 rounded-xl border border-emerald-200 bg-white text-sm text-gray-900"
          />
          <button
            type="submit"
            disabled={enviando || !texto.trim()}
            className="min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
          >
            {enviando ? "Enviando…" : "Enviar"}
          </button>
        </form>
      )}
    </div>
  );
}
