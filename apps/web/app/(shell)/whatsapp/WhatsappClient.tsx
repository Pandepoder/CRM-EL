"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Bell,
  Bot,
  CheckCircle,
  Loader2,
  Megaphone,
  MessageCircle,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Wifi,
  WifiOff,
  XCircle
} from "lucide-react";

import { avisar } from "@/lib/avisos";
import { MUNICIPIOS_JALISCO } from "@/lib/municipios-jalisco";
import type { ConversacionListaItem, ResumenCuentaWhatsapp } from "@/lib/whatsapp-servicio";

type TabKey = "conversaciones" | "campanas" | "reglas" | "conexion";

type CuentaConQr = ResumenCuentaWhatsapp & { qrDataUrl?: string | null };

type CampanaItem = {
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

type ReglaItem = {
  id: string;
  kind: string;
  name: string;
  messageTemplate: string;
  month: number | null;
  day: number | null;
  sendHour: number;
  enabled: boolean;
  municipalityId: string | null;
  municipalityName: string | null;
};

type HiloRespuesta = {
  conversacion: {
    id: string;
    nombre: string;
    tipo: string;
    contactId: string | null;
    userProfileId: string | null;
    dioBaja: boolean;
    aiPaused: boolean;
    lastMessageAt: string;
  };
  mensajes: Array<{
    id: string;
    direction: string;
    texto: string;
    messageType: string;
    mediaUrl: string | null;
    aiIntent: string | null;
    aiConfidence: number | null;
    deliveryStatus: string | null;
    sentByName: string | null;
    createdAt: string;
  }>;
};

const ETIQUETA_ESTADO_CUENTA: Record<string, string> = {
  connected: "Conectado",
  qr: "Esperando escaneo de QR",
  connecting: "Conectando…",
  disconnected: "Desconectado",
  error: "Error de conexión"
};

const ETIQUETA_TIPO_REGLA: Record<string, string> = {
  cumpleanos: "Cumpleaños",
  fecha_conmemorativa: "Fecha conmemorativa",
  agenda_diaria: "Agenda matutina",
  stock_bajo: "Logística por agotarse",
  incidencias_rezagadas: "Incidencias +7 días"
};

export default function WhatsappClient({
  esAdmin,
  esMaestro,
  municipioUsuario,
  convInicial,
  tabInicial,
  conversacionesIniciales,
  cuentaInicial,
  campanasIniciales,
  reglasIniciales
}: {
  esAdmin: boolean;
  esMaestro: boolean;
  municipioUsuario: string | null;
  convInicial: string | null;
  tabInicial: string | null;
  conversacionesIniciales: ConversacionListaItem[];
  cuentaInicial: ResumenCuentaWhatsapp | null;
  campanasIniciales: CampanaItem[];
  reglasIniciales: ReglaItem[];
}) {
  const tabPorDefecto: TabKey =
    tabInicial === "conexion" && esMaestro
      ? "conexion"
      : tabInicial === "campanas" && esAdmin
        ? "campanas"
        : tabInicial === "reglas" && esAdmin
          ? "reglas"
          : esMaestro && cuentaInicial && cuentaInicial.status !== "connected" && conversacionesIniciales.length === 0
            ? "conexion"
            : "conversaciones";

  const [tab, setTab] = useState<TabKey>(tabPorDefecto);

  // --- Conversaciones ---
  const [conversaciones, setConversaciones] = useState<ConversacionListaItem[]>(conversacionesIniciales);
  const [busqueda, setBusqueda] = useState("");
  const [filtroTipo, setFiltroTipo] = useState<"todos" | "ciudadano" | "equipo">("todos");
  const [soloNoLeidas, setSoloNoLeidas] = useState(false);
  const [convActivaId, setConvActivaId] = useState<string | null>(convInicial);
  const [hilo, setHilo] = useState<HiloRespuesta | null>(null);
  const [cargandoHilo, setCargandoHilo] = useState(false);
  const [textoRespuesta, setTextoRespuesta] = useState("");
  const [enviandoMensaje, setEnviandoMensaje] = useState(false);

  // --- Conexión QR y simulador (solo admin) ---
  const [cuenta, setCuenta] = useState<CuentaConQr | null>(cuentaInicial);
  const [limiteInput, setLimiteInput] = useState<string>(String(cuentaInicial?.dailyLimit ?? 150));
  const [ejecutandoCmd, setEjecutandoCmd] = useState(false);
  const [simTel, setSimTel] = useState("3312345678");
  const [simTexto, setSimTexto] = useState("");
  const [simCargando, setSimCargando] = useState(false);
  const [simResultado, setSimResultado] = useState<{ respuesta: string | null; intencion: string | null; fuente: string | null } | null>(null);

  // --- Campañas (solo admin) ---
  const [campanas, setCampanas] = useState<CampanaItem[]>(campanasIniciales);
  const [campNombre, setCampNombre] = useState("");
  const [campTipo, setCampTipo] = useState<"conmemorativo" | "difusion" | "alerta">("conmemorativo");
  const [campMensaje, setCampMensaje] = useState("¡Hola, {{nombre}}! Te saludamos desde Jalisco OS. (Responde BAJA si no deseas recibir estos avisos.)");
  const [campMunicipio, setCampMunicipio] = useState(esMaestro ? "" : municipioUsuario ?? "");
  const [campMilitancia, setCampMilitancia] = useState("todas");
  const [campSoloOptIn, setCampSoloOptIn] = useState(false);
  const [campPreview, setCampPreview] = useState<number | null>(null);
  const [guardandoCamp, setGuardandoCamp] = useState(false);

  // --- Reglas automáticas (solo admin) ---
  const [reglas, setReglas] = useState<ReglaItem[]>(reglasIniciales);
  const [nuevaReglaNombre, setNuevaReglaNombre] = useState("");
  const [nuevaReglaMes, setNuevaReglaMes] = useState("5");
  const [nuevaReglaDia, setNuevaReglaDia] = useState("10");
  const [nuevaReglaHora, setNuevaReglaHora] = useState("9");
  const [nuevaReglaTexto, setNuevaReglaTexto] = useState("¡Hola, {{nombre}}! Te deseamos un gran día desde Jalisco OS.");
  const [guardandoRegla, setGuardandoRegla] = useState(false);

  const finChatRef = useRef<HTMLDivElement>(null);

  const cargarConversaciones = useCallback(async () => {
    try {
      const r = await fetch("/api/whatsapp/conversaciones/consulta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: busqueda.trim() || undefined, tipo: filtroTipo, soloNoLeidas })
      });
      if (!r.ok) return;
      const data = (await r.json()) as { items: ConversacionListaItem[] };
      setConversaciones(data.items);
    } catch {
      /* sin señal */
    }
  }, [busqueda, filtroTipo, soloNoLeidas]);

  const cargarHilo = useCallback(async (id: string) => {
    setCargandoHilo(true);
    try {
      const r = await fetch(`/api/whatsapp/conversaciones/${id}`);
      if (!r.ok) {
        setHilo(null);
        return;
      }
      const data = (await r.json()) as HiloRespuesta;
      setHilo(data);
      setTimeout(() => finChatRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }), 50);
    } finally {
      setCargandoHilo(false);
    }
  }, []);

  const cargarCuenta = useCallback(async () => {
    if (!esMaestro) return;
    try {
      const r = await fetch("/api/whatsapp/cuenta");
      if (!r.ok) return;
      const data = (await r.json()) as CuentaConQr;
      setCuenta(data);
    } catch {
      /* sin señal */
    }
  }, [esMaestro]);

  const cargarCampanas = useCallback(async () => {
    if (!esAdmin) return;
    const r = await fetch("/api/whatsapp/campanas");
    if (r.ok) {
      const d = (await r.json()) as { items: CampanaItem[] };
      setCampanas(d.items);
    }
  }, [esAdmin]);

  const cargarReglas = useCallback(async () => {
    if (!esAdmin) return;
    const r = await fetch("/api/whatsapp/reglas");
    if (r.ok) {
      const d = (await r.json()) as { items: ReglaItem[] };
      setReglas(d.items);
    }
  }, [esAdmin]);

  useEffect(() => {
    if (convActivaId) void cargarHilo(convActivaId);
  }, [convActivaId, cargarHilo]);

  // Refresco automático del QR / estado cada 4 s mientras está en la pestaña de conexión
  useEffect(() => {
    if (!esMaestro || tab !== "conexion") return;
    void cargarCuenta();
    const timer = window.setInterval(() => {
      void cargarCuenta();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [esMaestro, tab, cargarCuenta]);

  // Refresco suave de conversaciones cada 8 s en la bandeja
  useEffect(() => {
    if (tab !== "conversaciones") return;
    const timer = window.setInterval(() => {
      void cargarConversaciones();
      if (convActivaId) void cargarHilo(convActivaId);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [tab, convActivaId, cargarConversaciones, cargarHilo]);

  async function handleEnviarRespuesta(e?: React.FormEvent) {
    e?.preventDefault();
    if (!convActivaId || !textoRespuesta.trim() || enviandoMensaje) return;
    setEnviandoMensaje(true);
    try {
      const r = await fetch("/api/whatsapp/mensajes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: convActivaId, texto: textoRespuesta.trim() })
      });
      const data = (await r.json()) as { ok?: boolean; message?: string };
      if (!r.ok) {
        avisar(data.message || "No se pudo enviar el mensaje.", "error");
        return;
      }
      setTextoRespuesta("");
      await cargarHilo(convActivaId);
      await cargarConversaciones();
      avisar("Mensaje puesto en cola para envío.", "exito");
    } finally {
      setEnviandoMensaje(false);
    }
  }

  async function handleAlternarPausaIA() {
    if (!hilo) return;
    const nuevo = !hilo.conversacion.aiPaused;
    const r = await fetch(`/api/whatsapp/conversaciones/${hilo.conversacion.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aiPaused: nuevo })
    });
    if (r.ok) {
      setHilo({ ...hilo, conversacion: { ...hilo.conversacion, aiPaused: nuevo } });
      avisar(nuevo ? "Asistente pausado en este chat por 24 h." : "Asistente reactivado en este chat.", "info");
    }
  }

  async function handleComandoCuenta(command?: "connect" | "disconnect" | "reset_auth", incluirLimite = false) {
    setEjecutandoCmd(true);
    try {
      const dailyLimit = incluirLimite ? Number(limiteInput) : undefined;
      const r = await fetch("/api/whatsapp/cuenta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(command ? { command } : {}), ...(dailyLimit ? { dailyLimit } : {}) })
      });
      const d = (await r.json()) as { message?: string };
      if (!r.ok) {
        avisar(d.message || "No se pudo ejecutar la acción.", "error");
        return;
      }
      avisar(command === "connect" ? "Solicitando conexión y código QR…" : "Cambios guardados.", "exito");
      await cargarCuenta();
    } finally {
      setEjecutandoCmd(false);
    }
  }

  async function handleSimular(e: React.FormEvent) {
    e.preventDefault();
    if (!simTel.trim() || !simTexto.trim()) return;
    setSimCargando(true);
    try {
      const r = await fetch("/api/whatsapp/simular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ telefono: simTel.trim(), texto: simTexto.trim() })
      });
      const d = (await r.json()) as { respuesta?: string | null; intencion?: string | null; fuente?: string | null; message?: string };
      if (!r.ok) {
        avisar(d.message || "Error al simular.", "error");
        return;
      }
      setSimResultado({ respuesta: d.respuesta ?? null, intencion: d.intencion ?? null, fuente: d.fuente ?? null });
      setSimTexto("");
      void cargarConversaciones();
    } finally {
      setSimCargando(false);
    }
  }

  async function handlePrevisualizarCampana() {
    const r = await fetch("/api/whatsapp/campanas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        previewOnly: true,
        segmentFilters: {
          municipio: campMunicipio || undefined,
          militancia: campMilitancia,
          soloConOptIn: campSoloOptIn
        }
      })
    });
    if (r.ok) {
      const d = (await r.json()) as { totalElegibles: number };
      setCampPreview(d.totalElegibles);
    }
  }

  async function handleCrearCampana(e: React.FormEvent) {
    e.preventDefault();
    setGuardandoCamp(true);
    try {
      const r = await fetch("/api/whatsapp/campanas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: campNombre,
          kind: campTipo,
          messageTemplate: campMensaje,
          segmentFilters: {
            municipio: campMunicipio || undefined,
            militancia: campMilitancia,
            soloConOptIn: campSoloOptIn
          },
          clientRequestId: crypto.randomUUID()
        })
      });
      const d = (await r.json()) as { message?: string; totalTargeted?: number };
      if (!r.ok) {
        avisar(d.message || "No se pudo crear la campaña.", "error");
        return;
      }
      setCampNombre("");
      setCampPreview(null);
      avisar(`Borrador creado para ${d.totalTargeted ?? 0} ciudadano(s). Revísalo y pulsa «Aprobar y enviar».`, "exito");
      await cargarCampanas();
    } finally {
      setGuardandoCamp(false);
    }
  }

  async function handleAccionCampana(id: string, accion: "aprobar" | "pausar" | "cancelar") {
    const r = await fetch(`/api/whatsapp/campanas/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion })
    });
    const d = (await r.json()) as { message?: string; encolados?: number };
    if (!r.ok) {
      avisar(d.message || "No se pudo actualizar la campaña.", "error");
      return;
    }
    avisar(
      accion === "aprobar" ? `Campaña aprobada: ${d.encolados ?? 0} mensajes en cola (envío pausado anti-bloqueo).` : "Campaña detenida.",
      "exito"
    );
    await cargarCampanas();
  }

  async function handleToggleRegla(regla: ReglaItem) {
    const r = await fetch("/api/whatsapp/reglas", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: regla.id, enabled: !regla.enabled })
    });
    if (r.ok) {
      setReglas((prev) => prev.map((x) => (x.id === regla.id ? { ...x, enabled: !x.enabled } : x)));
      avisar(!regla.enabled ? `Activada: ${regla.name}` : `Pausada: ${regla.name}`, "info");
    }
  }

  async function handleCrearReglaConmemorativa(e: React.FormEvent) {
    e.preventDefault();
    setGuardandoRegla(true);
    try {
      const r = await fetch("/api/whatsapp/reglas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "fecha_conmemorativa",
          name: nuevaReglaNombre,
          month: Number(nuevaReglaMes),
          day: Number(nuevaReglaDia),
          sendHour: Number(nuevaReglaHora),
          messageTemplate: nuevaReglaTexto,
          enabled: true
        })
      });
      const d = (await r.json()) as { message?: string };
      if (!r.ok) {
        avisar(d.message || "No se pudo guardar la fecha conmemorativa.", "error");
        return;
      }
      setNuevaReglaNombre("");
      avisar("Fecha conmemorativa agregada.", "exito");
      await cargarReglas();
    } finally {
      setGuardandoRegla(false);
    }
  }

  // La línea es una sola para todo el estado: su conexión (QR, reiniciar, límite diario) y el simulador
  // son solo del maestro. Campañas y reglas, de toda administración, cada quien en su municipio.
  const todasLasPestanas: ReadonlyArray<{ id: TabKey; label: string; soloAdmin?: boolean; soloMaestro?: boolean }> = [
    { id: "conversaciones", label: "Conversaciones" },
    { id: "campanas", label: "Conmemorativos y campañas", soloAdmin: true },
    { id: "reglas", label: "Cumpleaños y alertas", soloAdmin: true },
    { id: "conexion", label: "Conexión QR y pruebas", soloMaestro: true }
  ];
  const pestanas = todasLasPestanas.filter((t) => (!t.soloAdmin || esAdmin) && (!t.soloMaestro || esMaestro));

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-5">
      {/* Cabecera de estado */}
      <div className="bg-white rounded-3xl border border-gray-200 p-4 sm:p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 border border-emerald-200">
            <MessageCircle size={24} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-black text-gray-900">WhatsApp automatizado</h1>
            <p className="text-xs text-gray-600">
              Recibe mensajes, interpreta audios y textos, registra ciudadanos, envía alertas y felicitaciones.
            </p>
          </div>
        </div>
        {esAdmin && cuenta && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-extrabold border ${
                cuenta.status === "connected"
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : cuenta.status === "qr"
                    ? "bg-amber-50 text-amber-900 border-amber-200"
                    : "bg-slate-100 text-slate-700 border-slate-200"
              }`}
            >
              {cuenta.status === "connected" ? <Wifi size={14} aria-hidden="true" /> : <WifiOff size={14} aria-hidden="true" />}
              {ETIQUETA_ESTADO_CUENTA[cuenta.status] ?? cuenta.status}
              {cuenta.connectedPhoneMask ? ` (${cuenta.connectedPhoneMask})` : ""}
            </span>
            <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-800 border border-indigo-200">
              <Sparkles size={13} aria-hidden="true" />
              {cuenta.geminiActivo ? "IA Gemini activa" : "Comandos locales activos"}
            </span>
          </div>
        )}
      </div>

      {/* Pestañas accesibles con desplazamiento horizontal limpio en 375 px */}
      <div
        role="tablist"
        aria-label="Secciones de WhatsApp"
        className="flex gap-2 overflow-x-auto pb-1 border-b border-gray-200"
      >
        {pestanas.map((p) => {
          const seleccionada = tab === p.id;
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              id={`wa-tab-${p.id}`}
              aria-selected={seleccionada}
              onClick={() => setTab(p.id)}
              className={`relative shrink-0 min-h-[44px] px-4 py-2 rounded-t-xl text-xs sm:text-sm font-extrabold transition-colors cursor-pointer ${
                seleccionada
                  ? "text-emerald-800 bg-emerald-50/70 after:content-[''] after:absolute after:inset-x-0 after:bottom-0 after:border-b-[3px] after:border-emerald-600"
                  : "text-gray-600 hover:bg-gray-100"
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: CONVERSACIONES */}
      <div role="tabpanel" aria-labelledby="wa-tab-conversaciones" hidden={tab !== "conversaciones"}>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Lista izquierda */}
          <div className="lg:col-span-5 bg-white rounded-3xl border border-gray-200 shadow-sm overflow-hidden flex flex-col">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void cargarConversaciones();
              }}
              className="p-3 border-b border-gray-100 space-y-2.5"
            >
              <label htmlFor="wa-buscar-chat" className="sr-only">
                Buscar conversación
              </label>
              <div className="flex gap-2">
                <input
                  id="wa-buscar-chat"
                  name="q"
                  type="search"
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  placeholder="Buscar por nombre o colonia…"
                  className="flex-1 min-h-[44px] px-3 rounded-xl border border-gray-200 bg-gray-50 text-sm text-gray-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="submit"
                  className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center cursor-pointer"
                  aria-label="Buscar"
                >
                  <Search size={18} aria-hidden="true" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(["todos", "ciudadano", "equipo"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setFiltroTipo(t);
                      setTimeout(() => void cargarConversaciones(), 0);
                    }}
                    className={`min-h-[36px] px-3 rounded-full text-xs font-bold cursor-pointer ${
                      filtroTipo === t ? "bg-slate-900 text-white" : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                    }`}
                  >
                    {t === "todos" ? "Todos" : t === "ciudadano" ? "Ciudadanos" : "Equipo"}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setSoloNoLeidas((v) => !v);
                    setTimeout(() => void cargarConversaciones(), 0);
                  }}
                  className={`min-h-[36px] px-3 rounded-full text-xs font-bold cursor-pointer ${
                    soloNoLeidas ? "bg-emerald-600 text-white" : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                  }`}
                >
                  No leídos
                </button>
              </div>
            </form>

            <div className="divide-y divide-gray-100 max-h-[540px] overflow-y-auto">
              {conversaciones.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <MessageCircle size={32} className="mx-auto text-gray-300" aria-hidden="true" />
                  <p className="text-sm font-bold text-gray-700">Todavía no hay conversaciones</p>
                  <p className="text-xs text-gray-500">
                    Cuando alguien escriba a tu número de WhatsApp (o uses el Simulador en «Conexión QR»), aparecerá aquí.
                  </p>
                </div>
              ) : (
                conversaciones.map((c) => {
                  const activa = c.id === convActivaId;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setConvActivaId(c.id)}
                      className={`w-full text-left p-3.5 hover:bg-emerald-50/40 transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                        activa ? "bg-emerald-50 border-l-4 border-emerald-600" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-extrabold text-sm text-gray-900 truncate">{c.nombre}</span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 shrink-0">
                            {c.tipo === "equipo" ? "Equipo" : c.tipo === "ciudadano" ? "Ciudadano" : "Nuevo"}
                          </span>
                        </div>
                        {c.colonia && <p className="text-[11px] text-gray-500 truncate">{c.colonia}</p>}
                        {c.ultimoMensaje && <p className="text-xs text-gray-600 truncate mt-1">{c.ultimoMensaje}</p>}
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className="text-[10px] text-gray-400">
                          {new Date(c.lastMessageAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}
                        </span>
                        {c.unreadCount > 0 && (
                          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-emerald-600 text-white text-[10px] font-black inline-flex items-center justify-center">
                            {c.unreadCount}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Hilo derecho */}
          <div className="lg:col-span-7 bg-white rounded-3xl border border-gray-200 shadow-sm flex flex-col min-h-[460px] max-h-[640px] overflow-hidden">
            {!convActivaId ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-gray-500 gap-2">
                <Bot size={36} className="text-emerald-500" aria-hidden="true" />
                <p className="text-sm font-bold text-gray-800">Elige una conversación</p>
                <p className="text-xs max-w-xs">
                  Verás los mensajes, qué entendió el asistente automático y podrás responder directo desde aquí.
                </p>
              </div>
            ) : cargandoHilo && !hilo ? (
              <div className="flex-1 flex items-center justify-center">
                <Loader2 size={24} className="animate-spin text-emerald-600" />
              </div>
            ) : !hilo ? (
              <div className="flex-1 flex items-center justify-center p-6 text-sm text-gray-500">
                No se pudo abrir esta conversación.
              </div>
            ) : (
              <>
                <div className="p-3.5 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
                  <div className="min-w-0">
                    <h2 className="font-black text-sm text-gray-900 truncate">{hilo.conversacion.nombre}</h2>
                    <div className="flex items-center gap-2 text-[11px] text-gray-500">
                      {hilo.conversacion.contactId && (
                        <Link href={`/crm/contacts/${hilo.conversacion.contactId}`} className="font-bold text-blue-600 hover:underline">
                          Abrir ficha del ciudadano →
                        </Link>
                      )}
                      {hilo.conversacion.dioBaja && (
                        <span className="text-rose-700 font-bold">Pidió baja (BAJA)</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleAlternarPausaIA}
                    className={`min-h-[40px] px-3 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer border ${
                      hilo.conversacion.aiPaused
                        ? "bg-amber-50 text-amber-900 border-amber-200"
                        : "bg-white text-gray-700 border-gray-200 hover:bg-gray-100"
                    }`}
                  >
                    {hilo.conversacion.aiPaused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
                    {hilo.conversacion.aiPaused ? "Reactivar bot" : "Pausar bot (24 h)"}
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/50">
                  {hilo.mensajes.map((m) => {
                    const saliente = m.direction === "outbound";
                    return (
                      <div key={m.id} className={`flex ${saliente ? "justify-end" : "justify-start"}`}>
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm shadow-sm whitespace-pre-wrap break-words ${
                            saliente
                              ? "bg-emerald-600 text-white rounded-br-sm"
                              : "bg-white border border-gray-200 text-gray-900 rounded-bl-sm"
                          }`}
                        >
                          {m.mediaUrl && (
                            <a href={m.mediaUrl} target="_blank" rel="noopener noreferrer" className="block mb-2 underline text-xs font-bold">
                              Ver archivo adjunto
                            </a>
                          )}
                          <p>{m.texto}</p>
                          <div className={`mt-1 flex items-center justify-end gap-2 text-[10px] ${saliente ? "text-emerald-100" : "text-gray-400"}`}>
                            {m.aiIntent && !saliente && (
                              <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-bold">
                                IA: {m.aiIntent.replace(/_/g, " ")}
                              </span>
                            )}
                            {m.sentByName && <span>{m.sentByName}</span>}
                            <span>{new Date(m.createdAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={finChatRef} />
                </div>

                <form onSubmit={handleEnviarRespuesta} className="p-3 border-t border-gray-100 bg-white flex gap-2 items-end">
                  <label htmlFor="wa-respuesta-input" className="sr-only">
                    Escribe tu respuesta
                  </label>
                  <textarea
                    id="wa-respuesta-input"
                    name="texto"
                    rows={1}
                    value={textoRespuesta}
                    disabled={hilo.conversacion.dioBaja || enviandoMensaje}
                    onChange={(e) => setTextoRespuesta(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleEnviarRespuesta();
                      }
                    }}
                    placeholder={hilo.conversacion.dioBaja ? "Este ciudadano dio baja a mensajes." : "Escribe una respuesta…"}
                    className="flex-1 min-h-[44px] max-h-28 px-3 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 resize-y focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:bg-gray-100"
                  />
                  <button
                    type="submit"
                    disabled={hilo.conversacion.dioBaja || enviandoMensaje || !textoRespuesta.trim()}
                    className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Send size={16} aria-hidden="true" /> Enviar
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      </div>

      {/* TAB 2: CAMPAÑAS Y CONMEMORATIVOS (SOLO ADMIN) */}
      {esAdmin && (
        <div role="tabpanel" aria-labelledby="wa-tab-campanas" hidden={tab !== "campanas"}>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <form onSubmit={handleCrearCampana} className="lg:col-span-5 bg-white rounded-3xl border border-gray-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center gap-2">
                <Megaphone size={18} className="text-emerald-600" aria-hidden="true" />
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
                  value={campNombre}
                  onChange={(e) => setCampNombre(e.target.value)}
                  placeholder="Ej. Felicitación Día de las Madres"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="camp-tipo" className="block text-xs font-bold text-gray-700 mb-1">
                    Tipo
                  </label>
                  <select
                    id="camp-tipo"
                    name="kind"
                    value={campTipo}
                    onChange={(e) => setCampTipo(e.target.value as "conmemorativo" | "difusion" | "alerta")}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm bg-white"
                  >
                    <option value="conmemorativo">Conmemorativo</option>
                    <option value="difusion">Aviso / Difusión</option>
                    <option value="alerta">Alerta comunitaria</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="camp-militancia" className="block text-xs font-bold text-gray-700 mb-1">
                    Militancia
                  </label>
                  <select
                    id="camp-militancia"
                    name="militancia"
                    value={campMilitancia}
                    onChange={(e) => setCampMilitancia(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm bg-white"
                  >
                    <option value="todas">Todos los ciudadanos</option>
                    <option value="confirmada">PAN Confirmada</option>
                    <option value="declarada">PAN Declarada</option>
                  </select>
                </div>
              </div>

              {esMaestro && (
                <div>
                  <label htmlFor="camp-municipio" className="block text-xs font-bold text-gray-700 mb-1">
                    Municipio (vacío = todos)
                  </label>
                  <select
                    id="camp-municipio"
                    name="municipio"
                    value={campMunicipio}
                    onChange={(e) => setCampMunicipio(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm bg-white"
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

              <div className="flex items-center gap-2">
                <input
                  id="camp-optin"
                  name="soloConOptIn"
                  type="checkbox"
                  checked={campSoloOptIn}
                  onChange={(e) => setCampSoloOptIn(e.target.checked)}
                  className="w-5 h-5 accent-emerald-600"
                />
                <label htmlFor="camp-optin" className="text-xs font-semibold text-gray-700">
                  Enviar solo a quienes ya autorizaron WhatsApp explícitamente
                </label>
              </div>

              <div>
                <label htmlFor="camp-mensaje" className="block text-xs font-bold text-gray-700 mb-1">
                  Mensaje * <span className="font-normal text-gray-500">(usa {"{{nombre}}"}, {"{{municipio}}"}, {"{{colonia}}"})</span>
                </label>
                <textarea
                  id="camp-mensaje"
                  name="messageTemplate"
                  rows={4}
                  required
                  value={campMensaje}
                  onChange={(e) => setCampMensaje(e.target.value)}
                  className="w-full p-3 rounded-xl border border-gray-200 text-sm"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handlePrevisualizarCampana}
                  className="min-h-[44px] px-4 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-xs font-extrabold text-gray-800 cursor-pointer"
                >
                  Calcular destinatarios
                </button>
                <button
                  type="submit"
                  disabled={guardandoCamp}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
                >
                  {guardandoCamp ? "Guardando…" : "Guardar borrador"}
                </button>
              </div>

              {campPreview !== null && (
                <p role="status" className="text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                  Llegaría a <strong>{campPreview.toLocaleString("es-MX")}</strong> ciudadano(s) activos con teléfono (excluyendo bajas).
                </p>
              )}
            </form>

            <div className="lg:col-span-7 bg-white rounded-3xl border border-gray-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-black text-base text-gray-900">Campañas recientes</h2>
                <button
                  type="button"
                  onClick={() => void cargarCampanas()}
                  className="min-h-[40px] px-3 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={14} aria-hidden="true" /> Actualizar
                </button>
              </div>

              {campanas.length === 0 ? (
                <p className="text-sm text-gray-500 py-8 text-center">Aún no hay campañas creadas.</p>
              ) : (
                <div className="space-y-3">
                  {campanas.map((c) => (
                    <div key={c.id} className="p-4 rounded-2xl border border-gray-200 bg-slate-50/50 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-extrabold text-sm text-gray-900">{c.name}</p>
                          <p className="text-[11px] text-gray-500">
                            {c.municipalityName || "Estatal"} · {c.totalSent}/{c.totalTargeted} enviados
                            {c.totalFailed > 0 ? ` · ${c.totalFailed} fallidos` : ""}
                          </p>
                        </div>
                        <span className="px-2.5 py-1 rounded-full text-[11px] font-black uppercase bg-white border border-gray-200 text-gray-800">
                          {c.status}
                        </span>
                      </div>
                      <p className="text-xs text-gray-700 line-clamp-2">{c.messageTemplate}</p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {(c.status === "borrador" || c.status === "pausada") && (
                          <button
                            type="button"
                            onClick={() => void handleAccionCampana(c.id, "aprobar")}
                            className="min-h-[40px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle size={14} aria-hidden="true" /> Aprobar y enviar
                          </button>
                        )}
                        {c.status === "enviando" && (
                          <button
                            type="button"
                            onClick={() => void handleAccionCampana(c.id, "pausar")}
                            className="min-h-[40px] px-3.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Pause size={14} aria-hidden="true" /> Pausar envío
                          </button>
                        )}
                        {c.status !== "completada" && c.status !== "cancelada" && (
                          <button
                            type="button"
                            onClick={() => void handleAccionCampana(c.id, "cancelar")}
                            className="min-h-[40px] px-3.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <XCircle size={14} aria-hidden="true" /> Cancelar
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: REGLAS AUTOMÁTICAS (CUMPLEAÑOS, CONMEMORATIVOS, ALERTAS) */}
      {esAdmin && (
        <div role="tabpanel" aria-labelledby="wa-tab-reglas" hidden={tab !== "reglas"}>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-white rounded-3xl border border-gray-200 p-5 shadow-sm space-y-3">
              <div className="flex items-center gap-2">
                <Bell size={18} className="text-indigo-600" aria-hidden="true" />
                <h2 className="font-black text-base text-gray-900">Automatizaciones programadas (hora Jalisco)</h2>
              </div>
              <p className="text-xs text-gray-500">
                El worker revisa cada minuto estas reglas y envía sin duplicar (1 vez por año en cumpleaños y conmemorativos).
              </p>

              <div className="space-y-3">
                {reglas.map((r) => (
                  <div key={r.id} className="p-4 rounded-2xl border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-extrabold text-sm text-gray-900">{r.name}</span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                          {ETIQUETA_TIPO_REGLA[r.kind] ?? r.kind}
                        </span>
                        <span className="text-[11px] text-gray-500">
                          {r.day && r.month ? `${r.day}/${r.month} · ` : ""}
                          {String(r.sendHour).padStart(2, "0")}:00 h
                        </span>
                      </div>
                      <p className="text-xs text-gray-600">{r.messageTemplate}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleRegla(r)}
                      className={`shrink-0 min-h-[44px] px-4 rounded-xl text-xs font-extrabold cursor-pointer ${
                        r.enabled
                          ? "bg-emerald-600 text-white hover:bg-emerald-700"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      {r.enabled ? "Activa" : "Pausada"}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleCrearReglaConmemorativa} className="lg:col-span-5 bg-white rounded-3xl border border-gray-200 p-5 shadow-sm space-y-4">
              <h2 className="font-black text-base text-gray-900">Agregar fecha conmemorativa</h2>
              <div>
                <label htmlFor="regla-nombre" className="block text-xs font-bold text-gray-700 mb-1">
                  Nombre de la fecha *
                </label>
                <input
                  id="regla-nombre"
                  name="name"
                  required
                  value={nuevaReglaNombre}
                  onChange={(e) => setNuevaReglaNombre(e.target.value)}
                  placeholder="Ej. Día del Maestro"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="regla-dia" className="block text-xs font-bold text-gray-700 mb-1">
                    Día
                  </label>
                  <input
                    id="regla-dia"
                    name="day"
                    type="text"
                    inputMode="numeric"
                    value={nuevaReglaDia}
                    onChange={(e) => setNuevaReglaDia(e.target.value.replace(/\D/g, ""))}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="regla-mes" className="block text-xs font-bold text-gray-700 mb-1">
                    Mes (1-12)
                  </label>
                  <input
                    id="regla-mes"
                    name="month"
                    type="text"
                    inputMode="numeric"
                    value={nuevaReglaMes}
                    onChange={(e) => setNuevaReglaMes(e.target.value.replace(/\D/g, ""))}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="regla-hora" className="block text-xs font-bold text-gray-700 mb-1">
                    Hora (0-23)
                  </label>
                  <input
                    id="regla-hora"
                    name="sendHour"
                    type="text"
                    inputMode="numeric"
                    value={nuevaReglaHora}
                    onChange={(e) => setNuevaReglaHora(e.target.value.replace(/\D/g, ""))}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="regla-texto" className="block text-xs font-bold text-gray-700 mb-1">
                  Mensaje *
                </label>
                <textarea
                  id="regla-texto"
                  name="messageTemplate"
                  rows={3}
                  required
                  value={nuevaReglaTexto}
                  onChange={(e) => setNuevaReglaTexto(e.target.value)}
                  className="w-full p-3 rounded-xl border border-gray-200 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={guardandoRegla}
                className="w-full min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {guardandoRegla ? "Guardando…" : "Agregar fecha automática"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 4: CONEXIÓN QR (BAILEYS GRATIS) Y SIMULADOR */}
      {esAdmin && (
        <div role="tabpanel" aria-labelledby="wa-tab-conexion" hidden={tab !== "conexion"}>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Tarjeta de conexión (modo temporal QR Baileys o Meta Cloud API) */}
            <div className="lg:col-span-6 bg-white rounded-3xl border border-gray-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <QrCode size={18} className="text-emerald-600" aria-hidden="true" />
                  <h2 className="font-black text-base text-gray-900">
                    {cuenta?.provider === "meta" ? "Conexión oficial · Meta Cloud API" : "Conectar WhatsApp por QR"}
                  </h2>
                </div>
                <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 uppercase">
                  {cuenta?.provider === "meta" ? "Meta oficial" : cuenta?.provider === "mock" ? "Pruebas" : "Baileys · Temporal"}
                </span>
              </div>

              {(cuenta?.provider ?? "baileys") === "baileys" && (
                <div className="p-3.5 rounded-2xl bg-sky-50 border border-sky-200 text-xs text-sky-950 space-y-1">
                  <p className="font-extrabold">Modo temporal por QR (hasta nuevo aviso)</p>
                  <p className="leading-relaxed">
                    Esta conexión gratuita funciona para operar de inmediato con un <strong>número dedicado de campaña</strong> (no personal)
                    y tope diario moderado. Cuando decidan pasar a <strong>Meta WhatsApp Cloud API</strong>, solo se cambia{" "}
                    <code className="font-mono bg-sky-100 px-1 rounded">WHATSAPP_PROVIDER=meta</code> y sus 4 credenciales en{" "}
                    <code className="font-mono bg-sky-100 px-1 rounded">.env</code> sin perder historial ni reglas.
                  </p>
                </div>
              )}

              {!cuenta?.workerActivo && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1">
                  <p className="font-extrabold">El proceso de WhatsApp no está corriendo todavía.</p>
                  <p>
                    En local arráncalo con <code className="font-mono bg-amber-100 px-1 rounded">pnpm whatsapp:worker</code>; en el servidor
                    corre solo con <code className="font-mono bg-amber-100 px-1 rounded">docker compose up -d --build</code>.
                  </p>
                </div>
              )}

              {cuenta?.lastError && (
                <p className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800">{cuenta.lastError}</p>
              )}

              {cuenta?.provider === "meta" ? (
                <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-1.5">
                  <p className="font-black text-sm text-emerald-950">
                    {cuenta.status === "connected" ? "Meta WhatsApp Cloud API activa" : "Faltan credenciales de Meta en .env"}
                  </p>
                  <p className="text-xs text-emerald-900">
                    Webhook configurado en <code className="font-mono bg-emerald-100 px-1 rounded">/api/webhooks/whatsapp</code> · Enviados hoy:{" "}
                    <strong>{cuenta.enviadosHoy}</strong> / {cuenta.dailyLimit} · En cola: <strong>{cuenta.enCola}</strong>
                  </p>
                </div>
              ) : cuenta?.qrDataUrl ? (
                <div className="flex flex-col items-center p-4 rounded-2xl bg-slate-50 border border-gray-200 space-y-3">
                  <img src={cuenta.qrDataUrl} alt="Código QR para vincular WhatsApp" className="w-60 h-60 rounded-xl bg-white p-2 border border-gray-200" />
                  <p className="text-xs text-center text-gray-700 font-semibold max-w-xs">
                    Abre <strong>WhatsApp → Dispositivos vinculados → Vincular un dispositivo</strong> y escanea este código.
                  </p>
                </div>
              ) : cuenta?.status === "connected" ? (
                <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 text-center space-y-1">
                  <CheckCircle size={32} className="mx-auto text-emerald-600" aria-hidden="true" />
                  <p className="font-black text-sm text-emerald-950">WhatsApp conectado y activo {cuenta.connectedPhoneMask ?? ""}</p>
                  <p className="text-xs text-emerald-800">
                    Enviados hoy: <strong>{cuenta.enviadosHoy}</strong> / {cuenta.dailyLimit} · En cola: <strong>{cuenta.enCola}</strong>
                  </p>
                </div>
              ) : (
                <div className="p-5 rounded-2xl bg-slate-50 border border-dashed border-gray-300 text-center space-y-2">
                  <p className="text-sm font-bold text-gray-700">Sin sesión vinculada</p>
                  <p className="text-xs text-gray-500">Pulsa «Conectar / Generar QR» para mostrar el código de vinculación.</p>
                </div>
              )}

              {cuenta?.provider !== "meta" && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={ejecutandoCmd}
                    onClick={() => void handleComandoCuenta("connect")}
                    className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
                  >
                    Conectar / Generar QR
                  </button>
                  <button
                    type="button"
                    disabled={ejecutandoCmd}
                    onClick={() => void handleComandoCuenta("disconnect")}
                    className="min-h-[44px] px-4 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-xs font-bold text-gray-800 cursor-pointer disabled:opacity-50"
                  >
                    Desconectar
                  </button>
                  <button
                    type="button"
                    disabled={ejecutandoCmd}
                    onClick={() => void handleComandoCuenta("reset_auth")}
                    className="min-h-[44px] px-4 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-bold text-rose-800 cursor-pointer disabled:opacity-50"
                  >
                    Cambiar número
                  </button>
                </div>
              )}

              <div className="pt-3 border-t border-gray-100 flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[160px]">
                  <label htmlFor="wa-limite-diario" className="block text-xs font-bold text-gray-700 mb-1">
                    Tope diario anti-bloqueo (mensajes/24 h)
                  </label>
                  <input
                    id="wa-limite-diario"
                    name="dailyLimit"
                    type="text"
                    inputMode="numeric"
                    value={limiteInput}
                    onChange={(e) => setLimiteInput(e.target.value.replace(/\D/g, ""))}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
                  />
                </div>
                <button
                  type="button"
                  disabled={ejecutandoCmd}
                  onClick={() => void handleComandoCuenta(undefined, true)}
                  className="min-h-[44px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer"
                >
                  Guardar tope
                </button>
              </div>
            </div>

            {/* Simulador de mensajes e intérprete */}
            <form onSubmit={handleSimular} className="lg:col-span-6 bg-white rounded-3xl border border-gray-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center gap-2">
                <Bot size={18} className="text-indigo-600" aria-hidden="true" />
                <h2 className="font-black text-base text-gray-900">Probar el bot y la interpretación ahora</h2>
              </div>
              <p className="text-xs text-gray-600">
                Simula un mensaje entrante real (por ejemplo <code className="font-mono bg-gray-100 px-1 rounded">VINCULAR 123456</code>,{" "}
                <code className="font-mono bg-gray-100 px-1 rounded">Alta María Pérez, tel 3311223344, col. Centro, Tonalá</code> o{" "}
                <code className="font-mono bg-gray-100 px-1 rounded">SI</code>).
              </p>

              <div>
                <label htmlFor="sim-tel" className="block text-xs font-bold text-gray-700 mb-1">
                  Teléfono simulado (10 dígitos)
                </label>
                <input
                  id="sim-tel"
                  name="telefono"
                  type="tel"
                  inputMode="numeric"
                  value={simTel}
                  onChange={(e) => setSimTel(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-gray-200 text-sm"
                />
              </div>

              <div>
                <label htmlFor="sim-texto" className="block text-xs font-bold text-gray-700 mb-1">
                  Mensaje que envía esa persona
                </label>
                <textarea
                  id="sim-texto"
                  name="texto"
                  rows={3}
                  value={simTexto}
                  onChange={(e) => setSimTexto(e.target.value)}
                  placeholder="Ej. Hola / Alta Juan López, 3319998877, Tonalá / /agenda"
                  className="w-full p-3 rounded-xl border border-gray-200 text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={simCargando || !simTexto.trim()}
                className="w-full min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {simCargando ? "Interpretando…" : "Enviar al bot de prueba"}
              </button>

              {simResultado && (
                <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-2">
                  <div className="flex flex-wrap gap-2 text-[11px] font-bold text-indigo-800">
                    <span>Intención: {simResultado.intencion ?? "—"}</span>
                    <span>· Motor: {simResultado.fuente ?? "reglas"}</span>
                  </div>
                  <p className="text-xs text-gray-900 whitespace-pre-wrap">{simResultado.respuesta ?? "(sin respuesta automática)"}</p>
                </div>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
