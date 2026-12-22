import { AlertCircle, CheckCircle, Circle, Loader2 } from "lucide-react";

import type { ResumenCuentaWhatsapp } from "@/lib/whatsapp-servicio";

type Estado = "listo" | "falta" | "esperando" | "opcional";
type Paso = { titulo: string; estado: Estado; detalle: string; opcional?: boolean };

/**
 * Lo que tiene que estar listo para que WhatsApp funcione, en palabras de todos los días y con su
 * estado real (se refresca solo con la pestaña). Solo lo ve el maestro: es la línea de todo el estado.
 * Lo que no se puede hacer desde la página (encender el servicio, poner la llave de la IA) se le pide
 * a quien administra el servidor, sin comandos.
 */
export function pasosDeConexion(cuenta: ResumenCuentaWhatsapp | null, hayQr: boolean): Paso[] {
  const servicio = Boolean(cuenta?.workerActivo);
  const conectada = cuenta?.status === "connected";
  const esMeta = cuenta?.provider === "meta";

  const pasoLinea: Paso = esMeta
    ? {
        titulo: "Línea conectada",
        estado: conectada ? "listo" : "falta",
        detalle: conectada
          ? "La conexión oficial de Meta está activa."
          : "Faltan los datos de la conexión oficial de Meta: pídeselos a quien administra el servidor."
      }
    : conectada
      ? {
          titulo: "Línea conectada",
          estado: "listo",
          detalle: `WhatsApp conectado${cuenta?.connectedPhoneMask ? ` (${cuenta.connectedPhoneMask})` : ""}. Si cambias de celular, usa «Cambiar número».`
        }
      : hayQr
        ? {
            titulo: "Línea conectada",
            estado: "esperando",
            detalle:
              "Abre WhatsApp en el celular de la campaña → Dispositivos vinculados → Vincular un dispositivo, y escanea el código de abajo."
          }
        : {
            titulo: "Línea conectada",
            estado: "falta",
            detalle: servicio
              ? "Pulsa «Conectar WhatsApp» y escanea el código con el celular de la campaña (un número de la campaña, nunca uno personal)."
              : "Primero tiene que estar encendido el servicio (paso 1)."
          };

  const vinculados = cuenta?.equipoVinculado ?? 0;
  const total = cuenta?.equipoTotal ?? 0;

  return [
    {
      titulo: "Servicio de WhatsApp encendido",
      estado: servicio ? "listo" : "falta",
      detalle: servicio
        ? "El servicio que manda y recibe los mensajes está funcionando."
        : "No responde. Pídele a quien administra el servidor que vuelva a subir el sistema: el servicio se enciende solo."
    },
    pasoLinea,
    {
      titulo: "El bot entiende texto libre (opcional)",
      opcional: true,
      estado: cuenta?.geminiActivo ? "listo" : "opcional",
      detalle: cuenta?.geminiActivo
        ? "La inteligencia artificial está activa: entiende mensajes escritos a su manera, notas de voz y fotos."
        : "Sin inteligencia artificial, el bot entiende comandos (alta, reporte, petición, /ayuda). Para que entienda texto libre y notas de voz, quien administra el servidor agrega la llave de Gemini."
    },
    {
      titulo: "Equipo con su WhatsApp ligado",
      estado: vinculados > 0 ? "listo" : "falta",
      detalle: `${vinculados} de ${total} ${total === 1 ? "persona ya ligó" : "personas ya ligaron"} su WhatsApp. Cada quien lo liga en Mi perfil → Seguridad → «Mi WhatsApp y alertas».`
    }
  ];
}

const ESTILO: Record<Estado, { caja: string; etiqueta: string; texto: string }> = {
  listo: { caja: "border-emerald-200 bg-emerald-50", etiqueta: "text-emerald-800", texto: "Listo" },
  falta: { caja: "border-amber-200 bg-amber-50", etiqueta: "text-amber-900", texto: "Falta" },
  esperando: { caja: "border-sky-200 bg-sky-50", etiqueta: "text-sky-900", texto: "Esperando" },
  opcional: { caja: "border-gray-200 bg-gray-50", etiqueta: "text-gray-700", texto: "Opcional" }
};

function Icono({ estado }: { estado: Estado }) {
  if (estado === "listo") return <CheckCircle size={20} className="text-emerald-600 shrink-0" aria-hidden="true" />;
  if (estado === "falta") return <AlertCircle size={20} className="text-amber-600 shrink-0" aria-hidden="true" />;
  if (estado === "esperando") return <Loader2 size={20} className="text-sky-600 shrink-0 animate-spin" aria-hidden="true" />;
  return <Circle size={20} className="text-gray-400 shrink-0" aria-hidden="true" />;
}

export function PasosConexion({ cuenta, hayQr }: { cuenta: ResumenCuentaWhatsapp | null; hayQr: boolean }) {
  const pasos = pasosDeConexion(cuenta, hayQr);
  const requeridos = pasos.filter((p) => !p.opcional);
  const requeridosListos = requeridos.filter((p) => p.estado === "listo").length;

  return (
    <section aria-labelledby="wa-pasos-titulo" className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 id="wa-pasos-titulo" className="font-black text-sm text-gray-900">
          Pasos para encender WhatsApp
        </h3>
        <p className="text-xs font-bold text-gray-600" aria-live="polite">
          {requeridosListos === requeridos.length ? "Todo listo ✅" : `${requeridosListos} de ${requeridos.length} listos`}
        </p>
      </div>
      <ol className="space-y-2">
        {pasos.map((p, i) => (
          <li key={p.titulo} className={`flex gap-3 p-3 rounded-2xl border ${ESTILO[p.estado].caja}`}>
            <Icono estado={p.estado} />
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-extrabold text-gray-900">
                {i + 1}. {p.titulo}{" "}
                <span className={`text-[11px] font-bold uppercase ${ESTILO[p.estado].etiqueta}`}>· {ESTILO[p.estado].texto}</span>
              </p>
              <p className="text-xs text-gray-700 leading-relaxed">{p.detalle}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="text-[11px] text-gray-500 leading-relaxed">
        Esta conexión por código QR es temporal. Más adelante se puede pasar a la conexión oficial de Meta sin perder
        conversaciones, reglas ni cumpleaños.
      </p>
    </section>
  );
}
