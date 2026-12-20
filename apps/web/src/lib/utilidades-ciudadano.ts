/**
 * Utilidades y apoyos entregados o solicitados por un ciudadano (tinacos, calentadores, despensas
 * o cualquier objeto futuro). Este módulo no toca la base: lo comparten el importador de Excel,
 * la ficha del ciudadano y los servicios de API.
 */

export const ESTADOS_UTILIDAD = ["pendiente", "entregado", "liquidado", "parcial"] as const;
export type EstadoUtilidad = (typeof ESTADOS_UTILIDAD)[number];

export const ETIQUETA_ESTADO_UTILIDAD: Record<EstadoUtilidad, string> = {
  pendiente: "Pendiente",
  entregado: "Entregado",
  liquidado: "Liquidado",
  parcial: "Con anticipo"
};

/** Sugerencias frecuentes para acelerar captura; el campo acepta cualquier objeto nuevo. */
export const SUGERENCIAS_DE_UTILIDAD = [
  "Tinaco",
  "Tinaco + base",
  "Calentador solar",
  "Cisterna",
  "Pintura",
  "Despensa",
  "Láminas",
  "Silla de ruedas"
] as const;

export type UtilidadDelCiudadano = {
  id: string;
  contactId: string;
  itemName: string;
  quantity: number | null;
  folio: string | null;
  requestedAt: string | null;
  totalCost: number | null;
  advanceAmount: number | null;
  deliveryStatus: EstadoUtilidad;
  notes: string | null;
  source: "manual" | "importacion";
  sourceSheet: string | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
};

export type UtilidadPreparada = {
  itemName: string;
  quantity: number | null;
  folio: string | null;
  requestedAt: Date | null;
  totalCost: number | null;
  advanceAmount: number | null;
  deliveryStatus: EstadoUtilidad;
  notes: string | null;
  sourceSheet: string | null;
};

function sinAcentos(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Interpreta una cantidad escrita en Excel («2», «2.0», «1000 abono»). Si es un entero positivo,
 * devuelve `cantidad`; si trae texto libre, la deja en `detalle` para no perder información.
 */
export function interpretarCantidadUtilidad(texto: string | undefined): { cantidad: number | null; detalle?: string } {
  const t = texto?.trim();
  if (!t) return { cantidad: null };
  const limpio = t.replace(/,/g, "");
  if (/^\d+(?:\.0+)?$/.test(limpio)) {
    const n = Number(limpio);
    if (Number.isInteger(n) && n > 0 && n <= 100_000) return { cantidad: n };
  }
  return { cantidad: null, detalle: `Cantidad: ${t}` };
}

/**
 * Interpreta un monto escrito en Excel («1500», «$3,000», «3 398», «4,578 / 2,620», «3000 mas 1950»).
 * Cuando el texto no es un único número, se devuelve en `detalle` para conservarlo en las notas.
 */
export function interpretarMontoUtilidad(texto: string | undefined): { monto: number | null; detalle?: string } {
  const t = texto?.trim();
  if (!t) return { monto: null };
  // Quita símbolo de pesos y espacios internos usados como separador de miles («3 398» -> «3398»).
  const sinSimbolo = t.replace(/^\$\s*/, "").replace(/\s+/g, "");
  // Si solo tiene dígitos, comas de miles y opcional punto decimal.
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(sinSimbolo) || /^\d+(?:\.\d{1,2})?$/.test(sinSimbolo)) {
    const n = Number(sinSimbolo.replace(/,/g, ""));
    if (Number.isFinite(n) && n >= 0 && n <= 100_000_000) return { monto: n };
  }
  return { monto: null, detalle: t };
}

/**
 * Fecha de pedido/entrega del Excel (2000..2100). Las fechas dañadas de Excel (como un serial fuera
 * de rango que llega como «20260-11-05») se descartan sin bloquear el renglón; un texto humano como
 * «08 de julio» se conserva en `detalle`.
 */
export function interpretarFechaDePedido(texto: string | undefined): { fecha: Date | null; detalle?: string } {
  const t = texto?.trim();
  if (!t) return { fecha: null };

  // Año de 5+ dígitos: serial corrupto convertido por Excel/lector (ej. 20260-11-05).
  if (/^[+-]?\d{5,}-\d{1,2}-\d{1,2}/.test(t)) return { fecha: null };

  const validar = (dia: number, mes: number, anio: number): Date | null => {
    if (anio < 2000 || anio > 2100) return null;
    const f = new Date(Date.UTC(anio, mes - 1, dia, 12, 0, 0));
    return f.getUTCDate() === dia && f.getUTCMonth() === mes - 1 && f.getUTCFullYear() === anio ? f : null;
  };

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) {
    const f = validar(Number(m[3]), Number(m[2]), Number(m[1]));
    return f ? { fecha: f } : { fecha: null };
  }

  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);
  if (m) {
    let anio = Number(m[3]);
    if (m[3]!.length === 2) anio += 2000;
    const f = validar(Number(m[1]), Number(m[2]), anio);
    return f ? { fecha: f } : { fecha: null, detalle: `Fecha del pedido: ${t}` };
  }

  if (/^\d{5}$/.test(t)) {
    const serie = Number(t);
    if (serie >= 36526 && serie <= 73050) {
      const f = new Date(Date.UTC(1899, 11, 30) + serie * 86_400_000);
      const validada = validar(f.getUTCDate(), f.getUTCMonth() + 1, f.getUTCFullYear());
      if (validada) return { fecha: validada };
    }
    return { fecha: null };
  }

  return { fecha: null, detalle: `Fecha del pedido: ${t}` };
}

/** Determina el estado de entrega a partir de las columnas del Excel. */
export function interpretarEstadoEntrega(
  entregado?: string,
  anticipo?: string,
  observaciones?: string
): EstadoUtilidad {
  const e = entregado ? sinAcentos(entregado) : "";
  const o = observaciones ? sinAcentos(observaciones) : "";

  if (/\b(si|entregad[oa]|fisic[oa]|complet[oa])\b/.test(e)) return "entregado";
  if (/\b(liquidad[oa]|pagad[oa]|contado|comtado)\b/.test(e) || /\b(dejo\s+liquidad[oa]|dejo\s+pagad[oa]|liquidad[oa]|contado|comtado)\b/.test(o)) {
    return "liquidado";
  }
  if ((anticipo && anticipo.trim().length > 0) || /\b(abono|anticipo)\b/.test(o)) return "parcial";
  return "pendiente";
}

export type DatosUtilidadExcel = {
  producto?: string | undefined;
  cantidad?: string | undefined;
  folio?: string | undefined;
  fechaPedido?: string | undefined;
  costoTotal?: string | undefined;
  anticipo?: string | undefined;
  entregado?: string | undefined;
  nota?: string | undefined;
};

/**
 * Construye el registro estructurado de utilidad desde un renglón del Excel, o `null` si el renglón
 * no trae información de producto/apoyo.
 */
export function construirUtilidadDesdeExcel(d: DatosUtilidadExcel, hoja?: string): UtilidadPreparada | null {
  const producto = d.producto?.trim();
  const hayOtros = Boolean(d.folio?.trim() || d.costoTotal?.trim() || d.anticipo?.trim() || d.entregado?.trim());
  if (!producto && !hayOtros) return null;

  const { cantidad, detalle: detalleCant } = interpretarCantidadUtilidad(d.cantidad);
  const { monto: costo, detalle: detalleCosto } = interpretarMontoUtilidad(d.costoTotal);
  const { monto: anticipo, detalle: detalleAnticipo } = interpretarMontoUtilidad(d.anticipo);
  const { fecha: fechaPedido, detalle: detalleFecha } = interpretarFechaDePedido(d.fechaPedido);

  const estado = interpretarEstadoEntrega(d.entregado, d.anticipo, d.nota);
  const extras: string[] = [];
  if (detalleCant) extras.push(detalleCant);
  if (detalleCosto) extras.push(`Costo: ${detalleCosto}`);
  if (detalleAnticipo) extras.push(`Anticipo: ${detalleAnticipo}`);
  if (detalleFecha) extras.push(detalleFecha);
  if (d.entregado?.trim() && !/^(si|s[ií]|no|pagado|liquidado|entregado)$/i.test(d.entregado.trim())) {
    extras.push(`Entrega: ${d.entregado.trim()}`);
  }
  if (d.nota?.trim()) extras.push(d.nota.trim());

  const notes = extras.length > 0 ? extras.join(" · ").slice(0, 1000) : null;

  return {
    itemName: (producto || "Apoyo / utilidad").slice(0, 300),
    quantity: cantidad,
    folio: d.folio?.trim().slice(0, 60) || null,
    requestedAt: fechaPedido,
    totalCost: costo,
    advanceAmount: anticipo,
    deliveryStatus: estado,
    notes,
    sourceSheet: hoja?.trim().slice(0, 120) || null
  };
}

const formatoPesos = (n: number) => `$${n.toLocaleString("es-MX")}`;

/**
 * Resumen compacto para la nota inicial del ciudadano al importar desde Excel, combinando
 * observaciones, teléfonos adicionales (cuando una celda trajo dos) y datos de la utilidad.
 */
export function resumenInicialDeImportacion(opciones: {
  utilidad: UtilidadPreparada | null;
  nota?: string | undefined;
  telefonosAdicionales?: readonly string[];
}): string | undefined {
  const partes: string[] = [];
  const u = opciones.utilidad;
  if (u) {
    const encabezado = u.sourceSheet ? `[${u.sourceSheet}] ` : "";
    const cantidad = u.quantity && u.quantity > 1 ? ` × ${u.quantity}` : "";
    partes.push(`${encabezado}${u.itemName}${cantidad}`);
    if (u.folio) partes.push(`Folio ${u.folio}`);
    if (u.totalCost !== null) partes.push(`Costo ${formatoPesos(u.totalCost)}`);
    if (u.advanceAmount !== null) partes.push(`Anticipo ${formatoPesos(u.advanceAmount)}`);
    partes.push(ETIQUETA_ESTADO_UTILIDAD[u.deliveryStatus]);
    if (u.notes) partes.push(u.notes);
  } else if (opciones.nota?.trim()) {
    partes.push(opciones.nota.trim());
  }

  if (opciones.telefonosAdicionales && opciones.telefonosAdicionales.length > 0) {
    partes.push(`Tel. adicional: ${opciones.telefonosAdicionales.join(", ")}`);
  }

  const texto = partes.join(" · ").trim();
  return texto ? texto.slice(0, 1500) : undefined;
}
