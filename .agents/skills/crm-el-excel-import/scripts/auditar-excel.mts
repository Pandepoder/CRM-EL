import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../../../..");

const readExcelModule = await import(
  pathToFileURL(path.resolve(repoRoot, "apps/web/node_modules/read-excel-file/node/index.js")).href
);
const readXlsxFile: (
  input: string,
  options?: { parseNumber?: (text: string) => unknown }
) => Promise<Array<{ sheet: string; data: unknown[][] }>> = readExcelModule.default;

const importar = await import(
  pathToFileURL(path.resolve(repoRoot, "apps/web/src/lib/importar-ciudadanos.ts")).href
);
const utilidades = await import(
  pathToFileURL(path.resolve(repoRoot, "apps/web/src/lib/utilidades-ciudadano.ts")).href
);

type DatosDelRenglon = Record<string, string | undefined>;

type RenglonDelArchivo = {
  renglon: number;
  hoja?: string;
  datos: DatosDelRenglon;
};

type LecturaDelArchivo =
  | { ok: true; renglones: RenglonDelArchivo[]; reconocidas: string[]; ignoradas: string[] }
  | { ok: false; error: string };

const {
  TOPE_DE_BYTES,
  TOPE_DE_RENGLONES,
  claveDeRenglon,
  coordenadasDelRenglon,
  esCorreo,
  extraerTelefonos,
  fechaDelRenglon,
  inspeccionarHoja,
  leerRenglones,
  limpiarColonia,
  limpiarValorOpcional,
  nombreDelRenglon,
  repetidosConHoja,
  seccionDelRenglon
} = importar as {
  TOPE_DE_BYTES: number;
  TOPE_DE_RENGLONES: number;
  claveDeRenglon: (r: { renglon: number; hoja?: string }) => string;
  coordenadasDelRenglon: (d: DatosDelRenglon) => { lat: number; lng: number } | null | "invalida";
  esCorreo: (texto: string) => boolean;
  extraerTelefonos: (texto: string | null | undefined) => { principal: string | null; adicionales: string[] };
  fechaDelRenglon: (texto: string | undefined) => { dia: number; mes: number; anio: number } | null | "invalida";
  inspeccionarHoja: (
    hoja: readonly (readonly unknown[])[],
    mapaManual?: Readonly<Record<number, string | null>>
  ) => { filaTitulos: number; columnas: Array<{ indice: number; titulo: string; campo: string | null; muestra: string }>; faltan: string[] };
  leerRenglones: (
    hoja: readonly (readonly unknown[])[],
    opciones?: { hoja?: string; mapaManual?: Readonly<Record<number, string | null>> }
  ) => LecturaDelArchivo;
  limpiarColonia: (texto: string | null | undefined) => string | undefined;
  limpiarValorOpcional: (texto: string | null | undefined) => string | undefined;
  nombreDelRenglon: (d: DatosDelRenglon) => { displayName: string };
  repetidosConHoja: (renglones: readonly RenglonDelArchivo[]) => Map<string, { renglon: number; hoja?: string }>;
  seccionDelRenglon: (texto: string | undefined) => number | null | "invalida";
};

const { construirUtilidadDesdeExcel } = utilidades as {
  construirUtilidadDesdeExcel: (d: DatosDelRenglon, hoja?: string) => { itemName: string; deliveryStatus: string } | null;
};

const DISPLAY_NAME_MAX_LENGTH = 120;
const OTROS_MUNICIPIOS =
  /\b(zapopan|guadalajara|tlaquepaque|tlajomulco|el salto|zapotlanejo|juanacatlan|ixtlahuacan|chapala|puerto vallarta|tepatitlan|lagos de moreno)\b/i;

function evaluarRenglones(renglones: readonly RenglonDelArchivo[], conMuestras: boolean) {
  const repetidos = repetidosConHoja(renglones);
  const errores: Record<string, number> = {};
  const muestrasError: Record<string, string[]> = {};
  const longitudesTelInvalido: Record<string, number> = {};
  const telefonosListos = new Set<string>();
  const telefonosValidosTodos = new Set<string>();
  const mencionesOtroMunicipio: number[] = [];

  let listos = 0;
  let listosSinTel = 0;
  let listosSinCalle = 0;
  let listosConUtilidad = 0;
  let listosConTelAdicional = 0;
  let repCount = 0;

  const contarError = (clave: string, renglon: number, detalle?: string) => {
    errores[clave] = (errores[clave] ?? 0) + 1;
    if (conMuestras) {
      muestrasError[clave] = muestrasError[clave] ?? [];
      if (muestrasError[clave].length < 5) {
        muestrasError[clave].push(detalle ? `R${renglon}: ${detalle}` : `R${renglon}`);
      }
    }
  };

  for (const r of renglones) {
    const d = r.datos;
    const nom = nombreDelRenglon(d);
    const telBruto = limpiarValorOpcional(d.telefono);
    const tels = telBruto ? extraerTelefonos(telBruto) : { principal: null, adicionales: [] };
    if (tels.principal) telefonosValidosTodos.add(tels.principal);

    if (!nom.displayName) {
      contarError("sin_nombre", r.renglon, `campos=[${Object.keys(d).join(",")}]`);
      continue;
    }
    if (nom.displayName.replace(/\s+/g, " ").length > DISPLAY_NAME_MAX_LENGTH) {
      contarError("nombre_largo", r.renglon, `${nom.displayName.length} caracteres`);
      continue;
    }
    if (telBruto && !tels.principal) {
      const digitos = telBruto.replace(/\D/g, "").length;
      const k = String(digitos);
      longitudesTelInvalido[k] = (longitudesTelInvalido[k] ?? 0) + 1;
      contarError("telefono_invalido", r.renglon, `${telBruto} (${digitos} dígitos)`);
      continue;
    }
    if (repetidos.has(claveDeRenglon(r))) {
      repCount++;
      continue;
    }

    const calle = limpiarValorOpcional(d.calle);
    const numero = limpiarValorOpcional(d.numero);
    const colonia = limpiarColonia(d.colonia);
    const correo = limpiarValorOpcional(d.correo);

    if (!tels.principal && !calle) {
      contarError("sin_telefono_ni_domicilio", r.renglon, nom.displayName);
      continue;
    }
    if (numero && numero.length > 40) {
      contarError("numero_largo", r.renglon);
      continue;
    }
    if (colonia && colonia.length > 150) {
      contarError("colonia_larga", r.renglon);
      continue;
    }
    if (correo && !esCorreo(correo)) {
      contarError("correo_invalido", r.renglon);
      continue;
    }
    if (fechaDelRenglon(d.nacimiento) === "invalida") {
      contarError("fecha_invalida", r.renglon, d.nacimiento);
      continue;
    }
    if (seccionDelRenglon(d.seccion) === "invalida") {
      contarError("seccion_invalida", r.renglon, d.seccion);
      continue;
    }
    if (coordenadasDelRenglon(d) === "invalida") {
      contarError("coords_invalidas", r.renglon);
      continue;
    }

    listos++;
    if (tels.principal) telefonosListos.add(tels.principal);
    else listosSinTel++;
    if (!calle) listosSinCalle++;
    if (tels.adicionales.length > 0) listosConTelAdicional++;
    if (construirUtilidadDesdeExcel(d, r.hoja)) listosConUtilidad++;

    const textoGeo = `${calle ?? ""} ${colonia ?? ""}`
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    if (OTROS_MUNICIPIOS.test(textoGeo)) mencionesOtroMunicipio.push(r.renglon);
  }

  return {
    totalRenglones: renglones.length,
    listos,
    listosSinTel,
    listosSinCalle,
    listosConUtilidad,
    listosConTelAdicional,
    repetidos: repCount,
    errores,
    longitudesTelInvalido,
    telefonosListos,
    telefonosValidosTodos,
    mencionesOtroMunicipio,
    muestrasError
  };
}

const args = process.argv.slice(2);
const conMuestras = args.includes("--muestras");
const archivoArg = args.find((a) => !a.startsWith("--"));
if (!archivoArg) {
  console.error("Uso: pnpm exec tsx .agents/skills/crm-el-excel-import/scripts/auditar-excel.mts <ruta.xlsx> [--muestras]");
  process.exit(1);
}

const filePath = path.resolve(archivoArg);
if (!fs.existsSync(filePath)) {
  console.error(`Error: no existe el archivo "${filePath}".`);
  process.exit(1);
}

const stat = fs.statSync(filePath);
console.log("=== AUDITORÍA DE EXCEL PARA CRM-EL (/crm/importar) ===");
console.log(`Archivo: ${path.basename(filePath)}`);
console.log(`Extensión .xlsx: ${/\.xlsx$/i.test(filePath) ? "SÍ" : "NO (incompatible con /crm/importar)"}`);
console.log(`Tamaño: ${stat.size.toLocaleString("es-MX")} bytes (tope: ${TOPE_DE_BYTES.toLocaleString("es-MX")} -> ${stat.size <= TOPE_DE_BYTES ? "OK" : "EXCEDE"})`);

const hojas = await readXlsxFile(filePath);
console.log(`Hojas encontradas (${hojas.length}): ${hojas.map((h) => JSON.stringify(h.sheet)).join(", ")}`);

const telefonosHojasPrevias = new Set<string>();
const renglonesCombinados: RenglonDelArchivo[] = [];

for (let i = 0; i < hojas.length; i++) {
  const { sheet, data } = hojas[i]!;
  const nombreHoja = sheet.trim() || `Hoja ${i + 1}`;
  console.log(`\n========================================`);
  console.log(`HOJA ${i + 1}: ${JSON.stringify(sheet)} (filas leídas: ${data.length})`);

  let lectura = leerRenglones(data, { hoja: nombreHoja });
  let requirioMapeoManual = false;

  if (!lectura.ok) {
    const insp = inspeccionarHoja(data);
    const primeraSinMapear = insp.columnas.find((c) => c.campo === null);
    if (insp.faltan.includes("Nombre") && primeraSinMapear) {
      const simulada = leerRenglones(data, { hoja: nombreHoja, mapaManual: { [primeraSinMapear.indice]: "nombre" } });
      if (simulada.ok) {
        requirioMapeoManual = true;
        lectura = simulada;
        console.log(
          `  Estado: COMPATIBLE CON MAPEO MANUAL (en pantalla asignar «${primeraSinMapear.titulo}» -> «Nombre»)`
        );
      }
    }
  }

  if (!lectura.ok) {
    console.log(`  Estado: INCOMPATIBLE -> ${lectura.error}`);
    continue;
  }

  if (!requirioMapeoManual) {
    console.log(`  Estado: COMPATIBLE AUTOMÁTICAMENTE (${lectura.renglones.length} renglones con datos; tope ${TOPE_DE_RENGLONES})`);
  } else {
    console.log(`  Renglones tras mapear columna: ${lectura.renglones.length}`);
  }
  console.log(`  Columnas reconocidas: ${lectura.reconocidas.join(", ")}`);
  console.log(`  Columnas ignoradas: ${lectura.ignoradas.length > 0 ? lectura.ignoradas.join(", ") : "(ninguna)"}`);
  if (!lectura.reconocidas.includes("municipio")) {
    console.log("  Aviso municipio: sin columna «Municipio» (se detecta si viene escrito al final del domicilio/colonia; si no, aplica el municipio elegido arriba).");
  }

  const ev = evaluarRenglones(lectura.renglones, conMuestras);
  const totalErrores = Object.values(ev.errores).reduce((a, b) => a + b, 0);
  console.log(
    `  Resumen: listos=${ev.listos} (sin teléfono=${ev.listosSinTel}, sin domicilio=${ev.listosSinCalle}, con utilidad=${ev.listosConUtilidad}, con 2o tel=${ev.listosConTelAdicional}), repetidos=${ev.repetidos}, errores=${totalErrores}`
  );
  if (totalErrores > 0) console.log(`  Desglose errores: ${JSON.stringify(ev.errores)}`);
  if (Object.keys(ev.longitudesTelInvalido).length > 0) {
    console.log(`  Longitudes de dígitos en teléfonos inválidos: ${JSON.stringify(ev.longitudesTelInvalido)}`);
  }
  if (ev.mencionesOtroMunicipio.length > 0) {
    console.log(`  Menciones de otros municipios detectables (renglones): ${ev.mencionesOtroMunicipio.join(", ")}`);
  }

  if (i > 0 && telefonosHojasPrevias.size > 0) {
    let traslapeListos = 0;
    for (const t of ev.telefonosListos) if (telefonosHojasPrevias.has(t)) traslapeListos++;
    console.log(
      `  Traslape por teléfono contra hojas previas: ${traslapeListos} de ${ev.telefonosListos.size} listos con teléfono (${ev.listos - traslapeListos} netos nuevos en «Todas las hojas»)`
    );
  }
  for (const t of ev.telefonosValidosTodos) telefonosHojasPrevias.add(t);
  renglonesCombinados.push(...lectura.renglones);

  if (conMuestras && Object.keys(ev.muestrasError).length > 0) {
    console.log(`  Muestras de error (--muestras): ${JSON.stringify(ev.muestrasError, null, 2)}`);
  }
}

if (hojas.length > 1 && renglonesCombinados.length > 0) {
  const comb = evaluarRenglones(renglonesCombinados, false);
  console.log(`\n========================================`);
  console.log(
    `TOTAL COMBINADO (${hojas.length} hojas, incluyendo mapeo manual): renglones=${comb.totalRenglones}, listos=${comb.listos} (con utilidad=${comb.listosConUtilidad}), repetidos=${comb.repetidos}, errores=${Object.values(comb.errores).reduce((a, b) => a + b, 0)}`
  );
}
