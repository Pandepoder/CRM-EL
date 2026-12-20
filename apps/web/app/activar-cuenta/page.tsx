import "../publico.css";
import { MarcaAcceso } from "@/components/MarcaAcceso";
import ActivarCuentaClient from "./ActivarCuentaClient";

export const dynamic = "force-dynamic";

export default async function ActivarCuentaPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50">
      <MarcaAcceso volver={{ href: "/login", texto: "Iniciar sesión" }} />
      <main className="flex-1 flex items-center justify-center p-6">
        <ActivarCuentaClient token={token} />
      </main>
    </div>
  );
}
