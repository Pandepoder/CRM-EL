import { requirePageAccess } from "@/lib/authorization";
import { municipioDelUsuario } from "@/lib/municipio-usuario";
import { resolveUserNetworkScope } from "@/lib/network-hierarchy";
import { getServerSession } from "@/lib/session-server";
import {
  consultarConversacionesWhatsapp,
  limiteDiarioWhatsapp,
  listarCampanasWhatsapp,
  listarReglasWhatsapp,
  obtenerResumenCuentaWhatsapp
} from "@/lib/whatsapp-servicio";
import WhatsappClient from "./WhatsappClient";

export const dynamic = "force-dynamic";

export default async function WhatsappPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageAccess("/whatsapp");
  const session = await getServerSession();
  const params = await searchParams;
  const alcance = await resolveUserNetworkScope(session.userId);
  const municipioUsuario = await municipioDelUsuario(session.userId);

  const [conversacionesIniciales, cuentaInicial, campanasIniciales, reglasIniciales] = await Promise.all([
    consultarConversacionesWhatsapp(alcance).catch(() => []),
    alcance.isMaster ? obtenerResumenCuentaWhatsapp(alcance).catch(() => null) : Promise.resolve(null),
    alcance.isAdmin ? listarCampanasWhatsapp(alcance).catch(() => []) : Promise.resolve([]),
    alcance.isAdmin ? listarReglasWhatsapp(alcance).catch(() => []) : Promise.resolve([])
  ]);

  // Para decir cuánto tarda una campaña: el mismo tope diario que respeta el envío (F5, F8).
  const limiteDiario = alcance.isAdmin ? limiteDiarioWhatsapp() : 0;
  // Una regla o una campaña de quien no tiene municipio saldría a todo el estado (F2, U1): primero que le asignen uno.
  const puedeCrearReglas = alcance.isMaster || Boolean(alcance.adminMunicipalityId);

  const convParam = typeof params.conv === "string" ? params.conv : null;
  const tabParam = typeof params.tab === "string" ? params.tab : null;

  return (
    <WhatsappClient
      esAdmin={alcance.isAdmin}
      esMaestro={alcance.isMaster}
      municipioUsuario={municipioUsuario}
      convInicial={convParam}
      tabInicial={tabParam}
      conversacionesIniciales={conversacionesIniciales}
      cuentaInicial={cuentaInicial}
      campanasIniciales={campanasIniciales}
      reglasIniciales={reglasIniciales}
      limiteDiario={limiteDiario}
      puedeCrearReglas={puedeCrearReglas}
    />
  );
}
