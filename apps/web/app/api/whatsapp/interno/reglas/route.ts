import { NextResponse } from "next/server";

import { esPeticionInternaWhatsapp } from "@/lib/whatsapp-interno-auth";
import { procesarReglasProgramadas } from "@/lib/whatsapp-servicio";

export async function POST(request: Request) {
  if (!esPeticionInternaWhatsapp(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const resultado = await procesarReglasProgramadas();
  return NextResponse.json(resultado);
}
