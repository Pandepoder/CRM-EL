/**
 * Importar ciudadanos desde un Excel: lo que no toca la base. Lo usan la pantalla (`/crm/importar`, que lee
 * el archivo en el navegador) y el servidor (`importar-ciudadanos-servicio.ts`, que vuelve a validar todo).
 *
 * Reglas vigentes: importa solo administración; cada renglón requiere nombre y al menos teléfono (10 dígitos)
 * o domicilio; los valores de relleno («N/A», «S/N») se limpian; los repetidos y errores se reportan y no se
 * guardan; las columnas de apoyos/utilidades (tinacos u otros objetos) se anexan a la ficha; quien trae
 * domicilio sin coordenadas se busca después en el mapa.
 */

/** Más renglones que esto se piden en dos archivos: la revisión los compara todos contra el padrón. */
export const TOPE_DE_RENGLONES = 2000;
/** El tamaño del archivo, antes de abrirlo. */
export const TOPE_DE_BYTES = 5 * 1024 * 1024;
/** Cuántos se guardan por envío: un corte de señal a media importación pierde a lo más una tanda. */
export const RENGLONES_POR_TANDA = 100;
/** Cuántos se buscan por domicilio en cada envío (uno cada `ESPERA_ENTRE_BUSQUEDAS_MS`). */
export const UBICACIONES_POR_ENVIO = 5;
/**
 * OpenStreetMap acepta como mucho una consulta por segundo, y el buscador de domicilios de las brigadas sale
 * por la misma dirección del servidor: la importación va más despacio para dejarles lugar.
 */
export const ESPERA_ENTRE_BUSQUEDAS_MS = 1500;
/** Cuántos domicilios puede buscar una misma persona por hora. */
export const UBICACIONES_POR_HORA = 300;

export type CampoImportable =
  | "nombreCompleto"
  | "nombre"
  | "apellidoPaterno"
  | "apellidoMaterno"
  | "telefono"
  | "correo"
  | "calle"
  | "numero"
  | "colonia"
  | "municipio"
  | "seccion"
  | "latitud"
  | "longitud"
  | "coordenadas"
  | "nacimiento"
  | "nota"
  | "folio"
  | "producto"
  | "cantidad"
  | "fechaPedido"
  | "costoTotal"
  | "anticipo"
  | "entregado";

export const CAMPOS_DE_UTILIDAD: readonly CampoImportable[] = [
  "folio",
  "producto",
  "cantidad",
  "fechaPedido",
  "costoTotal",
  "anticipo",
  "entregado"
];

type Columna = { campo: CampoImportable; etiqueta: string; encabezados: readonly string[] };

/**
 * Las columnas que se reconocen y cómo se pueden llamar en el Excel. Se comparan sin acentos, sin mayúsculas y
 * sin signos («Teléfono», «TELEFONO» y «teléfono:» son lo mismo). El orden de la lista es el de la plantilla
 * seguido de los campos opcionales de utilidades/apoyos.
 */
export const COLUMNAS: readonly Columna[] = [
  { campo: "nombre", etiqueta: "Nombre", encabezados: ["nombre", "nombres", "nombre s"] },
  { campo: "apellidoPaterno", etiqueta: "Apellido paterno", encabezados: ["apellido paterno", "primer apellido", "paterno", "apellido"] },
  { campo: "apellidoMaterno", etiqueta: "Apellido materno", encabezados: ["apellido materno", "segundo apellido", "materno"] },
  { campo: "nombreCompleto", etiqueta: "Nombre completo", encabezados: ["nombre completo", "nombre y apellidos", "nombre del ciudadano", "ciudadano", "beneficiario"] },
  { campo: "telefono", etiqueta: "Teléfono", encabezados: ["telefono", "celular", "whatsapp", "tel", "cel", "movil", "telefono celular", "numero de telefono", "numero de celular"] },
  { campo: "correo", etiqueta: "Correo", encabezados: ["correo", "correo electronico", "email", "e mail", "mail"] },
  { campo: "calle", etiqueta: "Calle", encabezados: ["calle", "domicilio", "direccion", "calle y numero"] },
  // Sin «No.» ni «Núm.» a secas: en muchas listas es el número consecutivo (1, 2, 3…), no el de la casa.
  { campo: "numero", etiqueta: "Número", encabezados: ["numero", "numero exterior", "num ext", "no ext", "no exterior", "exterior", "numero de casa"] },
  { campo: "colonia", etiqueta: "Colonia", encabezados: ["colonia", "col", "fraccionamiento", "barrio"] },
  { campo: "municipio", etiqueta: "Municipio", encabezados: ["municipio", "mpio"] },
  { campo: "seccion", etiqueta: "Sección", encabezados: ["seccion", "seccion electoral", "secc", "sec"] },
  { campo: "latitud", etiqueta: "Latitud", encabezados: ["latitud", "lat"] },
  { campo: "longitud", etiqueta: "Longitud", encabezados: ["longitud", "lng", "lon", "long"] },
  { campo: "coordenadas", etiqueta: "Coordenadas", encabezados: ["coordenadas", "ubicacion gps", "gps"] },
  { campo: "nacimiento", etiqueta: "Fecha de nacimiento", encabezados: ["fecha de nacimiento", "nacimiento", "fecha nacimiento", "cumpleanos"] },
  { campo: "nota", etiqueta: "Nota", encabezados: ["nota", "notas", "observaciones", "comentarios"] },
  // Utilidades / apoyos opcionales (tinacos, calentadores o cualquier objeto futuro).
  // Sin «#» para no confundir el consecutivo de filas vacías con un folio real.
  { campo: "folio", etiqueta: "Folio", encabezados: ["folio", "num folio", "no folio", "numero de folio"] },
  { campo: "producto", etiqueta: "Producto / utilidad", encabezados: ["producto", "producto solicitado", "articulo", "apoyo", "utilidad", "objeto", "beneficio"] },
  { campo: "cantidad", etiqueta: "Cantidad", encabezados: ["cantidad", "cant", "piezas", "unidades"] },
  { campo: "fechaPedido", etiqueta: "Fecha del pedido", encabezados: ["fecha del pedido", "fecha pedido", "fecha de pedido", "fecha de solicitud", "fecha solicitud", "fecha entrega", "fecha de entrega"] },
  { campo: "costoTotal", etiqueta: "Costo total", encabezados: ["costo total", "costo", "precio", "precio total", "importe", "total"] },
  { campo: "anticipo", etiqueta: "Anticipo", encabezados: ["anticipo", "abono", "enganche", "pago inicial"] },
  { campo: "entregado", etiqueta: "¿Entregado?", encabezados: ["entregado", "entrega", "liquido entrega", "estatus entrega", "estado entrega", "liquidacion", "liquidado"] }
];

export const ETIQUETA_DE_CAMPO: Record<CampoImportable, string> = Object.fromEntries(COLUMNAS.map((c) => [c.campo, c.etiqueta])) as Record<
  CampoImportable,
  string
>;

/** Los títulos de la plantilla para descargar, en el orden en que se piden. */
export const TITULOS_DE_LA_PLANTILLA = [
  "Nombre",
  "Apellido paterno",
  "Apellido materno",
  "Teléfono",
  "Calle",
  "Número",
  "Colonia",
  "Municipio",
  "Sección",
  "Correo",
  "Fecha de nacimiento",
  "Latitud",
  "Longitud",
  "Nota"
] as const;

/** Lo que trae un renglón: siempre texto, ya recortado. Lo que no vino no está. */
export type DatosDelRenglon = { [Campo in CampoImportable]?: string | undefined };

export type RenglonDelArchivo = {
  /** El número de renglón como lo ve quien abre el Excel (el de los títulos es el 1, o el que sea). */
  renglon: number;
  /** Nombre de la pestaña cuando proviene de un libro con varias hojas. */
  hoja?: string | undefined;
  datos: DatosDelRenglon;
};

export type ColumnaDetectada = {
  indice: number;
  titulo: string;
  campo: CampoImportable | null;
  muestra: string;
};

export type InspeccionDeHoja = {
  filaTitulos: number;
  columnas: ColumnaDetectada[];
  faltan: string[];
};

export type LecturaDelArchivo =
  | { ok: true; renglones: RenglonDelArchivo[]; reconocidas: CampoImportable[]; ignoradas: string[] }
  | { ok: false; error: string };

const MAXIMO_POR_CAMPO = 300;

const RELLENO = /^(?:n\s*\/\s*a|n\.?\s*a\.?|s\s*\/\s*n|s\.?\s*n\.?|-+|_+|\.+|ningun[oa]?|no\s+tiene|no\s+aplica|sin\s+(?:dato|domicilio|calle|colonia|telefono|tel|numero))$/i;

export function normalizarEncabezado(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Valores de relleno («N/A», «S/N», «-», «Ninguno») que equivalen a celda vacía. */
export function esValorDeRelleno(texto: string | null | undefined): boolean {
  if (!texto) return true;
  const norm = texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  return !norm || RELLENO.test(norm);
}

/** Devuelve el texto recortado, o `undefined` si está vacío o es un valor de relleno («N/A», «S/N», «-»). */
export function limpiarValorOpcional(texto: string | null | undefined): string | undefined {
  const t = texto?.trim();
  if (!t || esValorDeRelleno(t)) return undefined;
  return t;
}

/**
 * Quita prefijos frecuentes de colonias («FRACC: LAS PALMAS» -> «LAS PALMAS», «COL. CENTRO» -> «CENTRO»)
 * sin romper nombres donde «Col.» abrevia «Colinas» («COL. DE TONALÁ»).
 */
export function limpiarColonia(texto: string | null | undefined): string | undefined {
  const t = limpiarValorOpcional(texto);
  if (!t) return undefined;
  const limpia = t
    .replace(/^fracc?(?:ionamiento)?\.?\s*[:.]?\s+/i, "")
    .replace(/^col(?:onia)?\.?\s*[:.]?\s+(?!de\b)/i, "")
    .trim();
  return limpia || t;
}

/** Identificador único de un renglón (incluye el nombre de hoja cuando se combinan varias pestañas). */
export function claveDeRenglon(r: { renglon: number; hoja?: string | undefined }): string {
  return r.hoja ? `${r.hoja}#${r.renglon}` : String(r.renglon);
}

const CAMPO_POR_ENCABEZADO = new Map<string, CampoImportable>(COLUMNAS.flatMap((c) => c.encabezados.map((e) => [e, c.campo] as const)));

/** Una celda como texto. Las fechas, como AAAA-MM-DD (el día que dice la celda, sin zona horaria). */
export function textoDeCelda(valor: unknown): string {
  if (valor === null || valor === undefined || typeof valor === "boolean") return "";
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) return "";
    const dos = (n: number) => String(n).padStart(2, "0");
    return `${valor.getUTCFullYear()}-${dos(valor.getUTCMonth() + 1)}-${dos(valor.getUTCDate())}`;
  }
  if (typeof valor === "number") return Number.isFinite(valor) ? String(valor) : "";
  return typeof valor === "string" ? valor.replace(/\s+/g, " ").trim() : "";
}

/** Las columnas de un renglón de títulos: a qué campo va cada una, y las que no se usan. */
export function emparejarEncabezados(titulos: readonly unknown[]): { columnas: Map<number, CampoImportable>; ignoradas: string[] } {
  const columnas = new Map<number, CampoImportable>();
  const usados = new Set<CampoImportable>();
  const ignoradas: string[] = [];
  titulos.forEach((titulo, indice) => {
    const texto = textoDeCelda(titulo);
    if (!texto) return;
    const campo = CAMPO_POR_ENCABEZADO.get(normalizarEncabezado(texto));
    // Dos columnas para lo mismo («Teléfono» y «Celular»): manda la primera; la otra se dice como no usada.
    if (!campo || usados.has(campo)) {
      ignoradas.push(texto);
      return;
    }
    usados.add(campo);
    columnas.set(indice, campo);
  });
  return { columnas, ignoradas };
}

/**
 * Encuentra la fila de títulos (entre las primeras diez) y devuelve el mapeo detectado más una muestra de
 * cada columna, permitiendo sobreescribir cualquier columna manualmente (por ejemplo «Column 1» -> «Nombre»).
 */
export function inspeccionarHoja(
  hoja: readonly (readonly unknown[])[],
  mapaManual?: Readonly<Record<number, CampoImportable | null>>
): InspeccionDeHoja {
  let mejor = { fila: -1, conocidas: 0 };
  hoja.slice(0, 10).forEach((fila, i) => {
    const conocidas = emparejarEncabezados(fila).columnas.size;
    if (conocidas > mejor.conocidas) mejor = { fila: i, conocidas };
  });

  // Si ninguna fila coincidió pero hay mapeo manual o encabezados personalizados, se toma la primera fila no vacía.
  if (mejor.fila < 0) {
    const primera = hoja.slice(0, 10).findIndex((fila) => fila.some((c) => textoDeCelda(c) !== ""));
    if (primera < 0) return { filaTitulos: -1, columnas: [], faltan: ["Nombre", "Teléfono o Calle"] };
    mejor = { fila: primera, conocidas: 0 };
  }

  const titulos = hoja[mejor.fila] ?? [];
  const base = emparejarEncabezados(titulos).columnas;
  const efectivos = new Map<number, CampoImportable | null>();

  const totalCols = titulos.length;
  for (let idx = 0; idx < totalCols; idx++) {
    const titulo = textoDeCelda(titulos[idx]);
    if (!titulo && !(mapaManual && idx in mapaManual)) continue;
    efectivos.set(idx, base.get(idx) ?? null);
  }

  // Aplica sobreescrituras manuales garantizando que ningún campo quede duplicado en dos columnas.
  if (mapaManual) {
    for (const [k, campo] of Object.entries(mapaManual)) {
      const idx = Number(k);
      if (!Number.isInteger(idx) || idx < 0) continue;
      if (campo !== null) {
        for (const [otroIdx, otroCampo] of efectivos.entries()) {
          if (otroIdx !== idx && otroCampo === campo) efectivos.set(otroIdx, null);
        }
      }
      efectivos.set(idx, campo);
    }
  }

  const columnas: ColumnaDetectada[] = [];
  for (const [indice, campo] of [...efectivos.entries()].sort((a, b) => a[0] - b[0])) {
    const titulo = textoDeCelda(titulos[indice]) || `Columna ${indice + 1}`;
    let muestra = "";
    for (let r = mejor.fila + 1; r < Math.min(hoja.length, mejor.fila + 20); r++) {
      const val = textoDeCelda(hoja[r]?.[indice]);
      if (val) {
        muestra = val.slice(0, 60);
        break;
      }
    }
    columnas.push({ indice, titulo, campo, muestra });
  }

  const campos = new Set(columnas.map((c) => c.campo).filter((c): c is CampoImportable => c !== null));
  const faltan: string[] = [];
  if (!campos.has("nombre") && !campos.has("nombreCompleto")) faltan.push("Nombre");
  if (!campos.has("telefono") && !campos.has("calle")) faltan.push("Teléfono o Calle");

  return { filaTitulos: mejor.fila, columnas, faltan };
}

const CAMPOS_CON_PERSONA: readonly CampoImportable[] = [
  "nombre",
  "nombreCompleto",
  "apellidoPaterno",
  "apellidoMaterno",
  "telefono",
  "calle",
  "colonia",
  "correo",
  "nota",
  "producto"
];

/**
 * Los renglones de la hoja, ya con su campo. Los títulos son el renglón (de los primeros diez) que más columnas
 * conocidas tiene: hay listas que arriba llevan el nombre del evento o la fecha.
 */
export function leerRenglones(
  hoja: readonly (readonly unknown[])[],
  opciones?: { hoja?: string | undefined; mapaManual?: Readonly<Record<number, CampoImportable | null>> | undefined }
): LecturaDelArchivo {
  const inspeccion = inspeccionarHoja(hoja, opciones?.mapaManual);
  const reconocidasList = inspeccion.columnas.filter((c): c is ColumnaDetectada & { campo: CampoImportable } => c.campo !== null);

  if (inspeccion.filaTitulos < 0 || reconocidasList.length === 0) {
    return { ok: false, error: "No encontramos los títulos de las columnas. La primera fila debe decir Nombre y al menos Teléfono o Calle…" };
  }

  if (inspeccion.faltan.length > 0) {
    const lista = inspeccion.faltan.map((f) => `«${f}»`).join(", ");
    return {
      ok: false,
      error: `Al archivo le falta${inspeccion.faltan.length > 1 ? "n las columnas" : " la columna"} ${lista}. Revisa los títulos o asígnalos manualmente.`
    };
  }

  const columnas = new Map<number, CampoImportable>(reconocidasList.map((c) => [c.indice, c.campo]));
  const ignoradas = inspeccion.columnas.filter((c) => c.campo === null).map((c) => c.titulo);
  const reconocidas = [...new Set(reconocidasList.map((c) => c.campo))];
  const nombreHoja = opciones?.hoja?.trim() || undefined;

  const renglones: RenglonDelArchivo[] = [];
  for (let i = inspeccion.filaTitulos + 1; i < hoja.length; i++) {
    const fila = hoja[i] ?? [];
    const datos: DatosDelRenglon = {};
    for (const [indice, campo] of columnas) {
      const texto = textoDeCelda(fila[indice]).slice(0, MAXIMO_POR_CAMPO);
      if (texto) datos[campo] = texto;
    }
    // Un renglón vacío o con solo metadatos arrastrados de plantilla (como «SI» en ¿Entregado? o folio sin persona) se salta.
    if (!CAMPOS_CON_PERSONA.some((c) => Boolean(datos[c]))) continue;
    renglones.push(nombreHoja ? { renglon: i + 1, hoja: nombreHoja, datos } : { renglon: i + 1, datos });
  }

  if (renglones.length === 0) return { ok: false, error: "El archivo tiene los títulos, pero ninguna persona debajo." };
  if (renglones.length > TOPE_DE_RENGLONES) {
    return {
      ok: false,
      error: `El archivo tiene ${renglones.length.toLocaleString("es-MX")} personas y se pueden importar hasta ${TOPE_DE_RENGLONES.toLocaleString("es-MX")} a la vez. Divídelo en varios archivos.`
    };
  }
  return { ok: true, renglones, reconocidas, ignoradas };
}

function parsearUnTelefono(texto: string): string | null {
  if (esValorDeRelleno(texto)) return null;
  let t = texto.trim();
  // Si viene en notación científica o con decimal «.0» (como XML de Excel o texto exportado),
  // se convierte numéricamente en vez de pegar el exponente («E9» / «E8») al final del número.
  if (/[eE.]/.test(t) && /^\+?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(t)) {
    const n = Number(t);
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    t = String(n);
  }
  let d = t.replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("521")) d = d.slice(3);
  else if (d.length === 12 && d.startsWith("52")) d = d.slice(2);
  return d.length === 10 ? d : null;
}

/**
 * Extrae el teléfono principal (10 dígitos) y cualquier teléfono adicional cuando la celda trae dos o más
 * separados por «/», «-», «,», «;» o «y» (por ejemplo «33 0000 1111-33 0000 2222» o «3300003333/ 3300004444»).
 */
export function extraerTelefonos(texto: string | null | undefined): { principal: string | null; adicionales: string[] } {
  if (!texto || esValorDeRelleno(texto)) return { principal: null, adicionales: [] };
  const directo = parsearUnTelefono(texto);
  if (directo) return { principal: directo, adicionales: [] };

  const digitosTotales = texto.replace(/\D/g, "").length;
  const separadorExplicito = /[/;,|\n]|\s+y\s+/i.test(texto);
  const guionEntreDos = digitosTotales >= 18 && /-/.test(texto);
  if (!separadorExplicito && !guionEntreDos) return { principal: null, adicionales: [] };

  const partes = separadorExplicito ? texto.split(/[/;,|\n]+|\s+y\s+/i) : texto.split("-");
  const validos: string[] = [];
  for (const parte of partes) {
    const tel = parsearUnTelefono(parte);
    if (tel && !validos.includes(tel)) validos.push(tel);
  }
  if (validos.length === 0) return { principal: null, adicionales: [] };
  return { principal: validos[0]!, adicionales: validos.slice(1) };
}

/**
 * El teléfono en sus diez dígitos, o `null` si no lo es. «+52 33 1234 5678», «52 1 33…», «(33) 1234-5678»
 * y notación científica de Excel («3.31234567E9») dan el mismo número de 10 dígitos sin corromperse.
 */
export function telefonoDeDiezDigitos(texto: string | null | undefined): string | null {
  return extraerTelefonos(texto).principal;
}

/** El nombre completo como se guarda (y se busca) en el Directorio. */
export function nombreDelRenglon(d: DatosDelRenglon): { firstName: string; lastName: string; maternalLastName: string; displayName: string } {
  const firstName = d.nombre?.trim() ?? "";
  const lastName = d.apellidoPaterno?.trim() ?? "";
  const maternalLastName = d.apellidoMaterno?.trim() ?? "";
  const partes = [firstName, lastName, maternalLastName].filter(Boolean).join(" ");
  return { firstName, lastName, maternalLastName, displayName: partes || (d.nombreCompleto?.trim() ?? "") };
}

/** Un número del Excel, con punto o con coma decimal. */
export function numeroDelExcel(texto: string | undefined): number | null {
  if (!texto) return null;
  const limpio = texto.trim().replace(/\s/g, "");
  const conPunto = limpio.includes(".") ? limpio.replace(/,/g, "") : limpio.replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(conPunto)) return null;
  const n = Number(conPunto);
  return Number.isFinite(n) ? n : null;
}

/**
 * Latitud y longitud de un renglón: de sus dos columnas o de una sola («20.62, -103.24»). `null` si no trae;
 * `"invalida"` si trae algo que no se entiende.
 */
export function coordenadasDelRenglon(d: DatosDelRenglon): { lat: number; lng: number } | null | "invalida" {
  let lat: number | null;
  let lng: number | null;
  if (d.latitud || d.longitud) {
    lat = numeroDelExcel(d.latitud);
    lng = numeroDelExcel(d.longitud);
  } else if (d.coordenadas) {
    const partes = d.coordenadas.split(/[,;]\s*|\s+/).filter(Boolean);
    if (partes.length !== 2) return "invalida";
    lat = numeroDelExcel(partes[0]);
    lng = numeroDelExcel(partes[1]);
  } else {
    return null;
  }
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return "invalida";
  return { lat, lng };
}

/** El número de sección, si es un entero positivo. */
export function seccionDelRenglon(texto: string | undefined): number | null | "invalida" {
  if (!texto) return null;
  const n = numeroDelExcel(texto.replace(/^secci[oó]n\s*/i, ""));
  return n !== null && Number.isInteger(n) && n > 0 ? n : "invalida";
}

/**
 * La fecha de nacimiento: AAAA-MM-DD (una celda con formato de fecha llega así), día/mes/año con «/», «-» o
 * «.», o el número de serie de Excel (una fecha sin formato). Año de dos cifras: el siglo que la hace pasada.
 * Un año solo no alcanza: el alta pide día y mes.
 */
export function fechaDelRenglon(texto: string | undefined, hoy = new Date()): { dia: number; mes: number; anio: number } | null | "invalida" {
  if (!texto) return null;
  const t = texto.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return validarFecha(Number(m[3]), Number(m[2]), Number(m[1]), hoy);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);
  if (m) {
    let anio = Number(m[3]);
    if (m[3]!.length === 2) anio += anio > hoy.getFullYear() % 100 ? 1900 : 2000;
    return validarFecha(Number(m[1]), Number(m[2]), anio, hoy);
  }
  // Cinco cifras, del 18 de mayo de 1927 en adelante. Cuatro cifras sueltas («1985») son un año, no una fecha.
  if (/^\d{5}$/.test(t)) {
    // Días desde el 30 de diciembre de 1899 (así cuenta Excel).
    const fecha = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000);
    return validarFecha(fecha.getUTCDate(), fecha.getUTCMonth() + 1, fecha.getUTCFullYear(), hoy);
  }
  return "invalida";
}

function validarFecha(dia: number, mes: number, anio: number, hoy: Date): { dia: number; mes: number; anio: number } | "invalida" {
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  const existe = fecha.getUTCDate() === dia && fecha.getUTCMonth() === mes - 1 && fecha.getUTCFullYear() === anio;
  return existe && anio >= 1900 && fecha.getTime() <= hoy.getTime() ? { dia, mes, anio } : "invalida";
}

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const esCorreo = (texto: string): boolean => texto.length <= 160 && CORREO.test(texto);

/**
 * El mismo teléfono dos veces en el archivo: del segundo en adelante, el renglón donde apareció primero.
 * Para libros combinados de varias hojas, usa `repetidosConHoja`.
 */
export function repetidosEnElArchivo(renglones: readonly RenglonDelArchivo[]): Map<number, number> {
  const primero = new Map<string, number>();
  const repetidos = new Map<number, number>();
  for (const r of renglones) {
    const tel = telefonoDeDiezDigitos(r.datos.telefono);
    if (!tel) continue;
    const antes = primero.get(tel);
    if (antes === undefined) primero.set(tel, r.renglon);
    else repetidos.set(r.renglon, antes);
  }
  return repetidos;
}

/**
 * El mismo teléfono dos veces en una o varias hojas combinadas, indexado por `claveDeRenglon`.
 */
export function repetidosConHoja(
  renglones: readonly RenglonDelArchivo[]
): Map<string, { renglon: number; hoja?: string | undefined }> {
  const primero = new Map<string, { renglon: number; hoja?: string | undefined }>();
  const repetidos = new Map<string, { renglon: number; hoja?: string | undefined }>();
  for (const r of renglones) {
    const tel = telefonoDeDiezDigitos(r.datos.telefono);
    if (!tel) continue;
    const antes = primero.get(tel);
    if (antes === undefined) primero.set(tel, { renglon: r.renglon, hoja: r.hoja });
    else repetidos.set(claveDeRenglon(r), antes);
  }
  return repetidos;
}
