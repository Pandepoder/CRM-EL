import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readSheet } from "read-excel-file/node";
import { describe, expect, it } from "vitest";

import {
  CAMPOS_DE_UTILIDAD,
  COLUMNAS,
  TITULOS_DE_LA_PLANTILLA,
  TOPE_DE_RENGLONES,
  coordenadasDelRenglon,
  emparejarEncabezados,
  esValorDeRelleno,
  extraerTelefonos,
  fechaDelRenglon,
  inspeccionarHoja,
  leerRenglones,
  limpiarColonia,
  nombreDelRenglon,
  repetidosConHoja,
  repetidosEnElArchivo,
  seccionDelRenglon,
  telefonoDeDiezDigitos,
  textoDeCelda
} from "./importar-ciudadanos";

/** Importar ciudadanos desde Excel: lo que se decide sin la base (columnas, teléfonos, fechas, coordenadas, utilidades). */

describe("las columnas del Excel", () => {
  it("se reconocen sin importar acentos, mayúsculas ni signos, y con sus otros nombres", () => {
    const { columnas, ignoradas } = emparejarEncabezados([
      "NOMBRE(S)",
      "Apellido Paterno",
      "Celular",
      "Domicilio",
      "Sección:",
      "Producto solicitado",
      "¿Entregado?",
      "Edad",
      "C.P."
    ]);
    expect([...columnas.values()]).toEqual(["nombre", "apellidoPaterno", "telefono", "calle", "seccion", "producto", "entregado"]);
    expect(ignoradas).toEqual(["Edad", "C.P."]);
  });

  it("«No.», «Núm.» y «#» a secas son el consecutivo de la lista, no el número de la casa ni folio", () => {
    const { columnas, ignoradas } = emparejarEncabezados(["#", "No.", "Núm.", "Nombre", "Teléfono", "Calle", "Número exterior"]);
    expect([...columnas.values()]).toEqual(["nombre", "telefono", "calle", "numero"]);
    expect(ignoradas).toEqual(["#", "No.", "Núm."]);
  });

  it("dos columnas para lo mismo: manda la primera y la otra se dice como no usada", () => {
    const { columnas, ignoradas } = emparejarEncabezados(["Nombre completo", "Teléfono", "WhatsApp", "Calle"]);
    expect([...columnas.entries()]).toEqual([[0, "nombreCompleto"], [1, "telefono"], [3, "calle"]]);
    expect(ignoradas).toEqual(["WhatsApp"]);
  });

  it("los títulos pueden no ir en la primera fila (una lista con el nombre del evento arriba)", () => {
    const lectura = leerRenglones([
      ["Simpatizantes del evento del 20 de noviembre"],
      [],
      ["Nombre", "Teléfono", "Calle", "¿Entregado?", "Edad"],
      ["Ana", 3312345678, "Hidalgo 21", "SI", 34],
      [null, null, null, "SI", null],
      ["  Beto  ", "33 1234 5679", "Morelos 5", null, null]
    ]);
    expect(lectura.ok).toBe(true);
    if (!lectura.ok) return;
    // El número de renglón es el que ve quien abre el Excel; el vacío (o con solo «SI» arrastrado) se salta sin contarse.
    expect(lectura.renglones).toEqual([
      { renglon: 4, datos: { nombre: "Ana", telefono: "3312345678", calle: "Hidalgo 21", entregado: "SI" } },
      { renglon: 6, datos: { nombre: "Beto", telefono: "33 1234 5679", calle: "Morelos 5" } }
    ]);
    expect(lectura.ignoradas).toEqual(["Edad"]);
  });

  it("acepta listas con Nombre + Calle (sin Teléfono) o Nombre + Teléfono (sin Calle), y rechaza si faltan ambos o Nombre", () => {
    expect(leerRenglones([["Nombre", "Calle"], ["Ana", "Hidalgo"]]).ok).toBe(true);
    expect(leerRenglones([["Nombre", "Teléfono"], ["Ana", "3312345678"]]).ok).toBe(true);
    const sinContacto = leerRenglones([["Nombre", "Correo"], ["Ana", "a@b.mx"]]);
    expect(sinContacto).toEqual({ ok: false, error: expect.stringContaining("«Teléfono o Calle»") });
    const sinNombre = leerRenglones([["Column 1", "DOMICILIO", "TELEFONO"], ["Ana", "Juárez 1", "3312345678"]]);
    expect(sinNombre).toEqual({ ok: false, error: expect.stringContaining("«Nombre»") });
    expect(leerRenglones([["hola"], ["mundo"]])).toEqual({ ok: false, error: expect.stringContaining("títulos") });
    expect(leerRenglones([["Nombre", "Teléfono", "Calle"]])).toEqual({ ok: false, error: expect.stringContaining("ninguna persona") });
  });

  it("permite mapear manualmente una columna no reconocida como «Column 1» -> «Nombre»", () => {
    const hoja = [
      ["Column 1", "DOMICILIO", "TELEFONO", "PRODUCTO", "PRECIO"],
      ["ANA LOPEZ", "JUAREZ #123", "33 1234 56 78", "CALENTADOR SOLAR", 4000]
    ];
    const insp = inspeccionarHoja(hoja);
    expect(insp.faltan).toEqual(["Nombre"]);
    expect(insp.columnas[0]).toMatchObject({ indice: 0, titulo: "Column 1", campo: null, muestra: "ANA LOPEZ" });

    const lectura = leerRenglones(hoja, { hoja: "febrero", mapaManual: { 0: "nombre" } });
    expect(lectura.ok).toBe(true);
    if (!lectura.ok) return;
    expect(lectura.renglones).toEqual([
      {
        renglon: 2,
        hoja: "febrero",
        datos: { nombre: "ANA LOPEZ", calle: "JUAREZ #123", telefono: "33 1234 56 78", producto: "CALENTADOR SOLAR", costoTotal: "4000" }
      }
    ]);
  });

  it(`más de ${TOPE_DE_RENGLONES} personas se piden en varios archivos`, () => {
    const hoja = [["Nombre", "Teléfono", "Calle"], ...Array.from({ length: TOPE_DE_RENGLONES + 1 }, (_, i) => [`P${i}`, "3300000000", "Calle"])];
    expect(leerRenglones(hoja)).toEqual({ ok: false, error: expect.stringContaining("Divídelo") });
  });

  it("las fechas de una celda con formato de fecha llegan como AAAA-MM-DD, sin correrse un día", () => {
    expect(textoDeCelda(new Date(Date.UTC(1990, 2, 15)))).toBe("1990-03-15");
    expect(textoDeCelda(true)).toBe("");
    expect(textoDeCelda({ algo: 1 })).toBe("");
  });

  it("la plantilla que se descarga tiene exactamente los títulos base que se reconocen", async () => {
    const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const hoja = await readSheet(fs.readFileSync(path.join(raiz, "public/plantilla-ciudadanos.xlsx")));
    expect(hoja[0]).toEqual([...TITULOS_DE_LA_PLANTILLA]);
    const { columnas, ignoradas } = emparejarEncabezados(hoja[0] ?? []);
    expect(ignoradas).toEqual([]);
    expect(columnas.size).toBe(TITULOS_DE_LA_PLANTILLA.length);
    // Cada campo base del ciudadano (salvo los alternativos y las utilidades opcionales) está en la plantilla.
    const enPlantilla = new Set(columnas.values());
    const excluidos = new Set<string>(["nombreCompleto", "coordenadas", ...CAMPOS_DE_UTILIDAD]);
    for (const c of COLUMNAS) if (!excluidos.has(c.campo)) expect(enPlantilla.has(c.campo), c.campo).toBe(true);
  });
});

describe("los datos de cada renglón", () => {
  it("el teléfono queda en sus diez dígitos, incluyendo notación científica de Excel y celdas con dos teléfonos", () => {
    expect(telefonoDeDiezDigitos("33 1234 5678")).toBe("3312345678");
    expect(telefonoDeDiezDigitos("(33) 1234-5678")).toBe("3312345678");
    expect(telefonoDeDiezDigitos("+52 33 1234 5678")).toBe("3312345678");
    expect(telefonoDeDiezDigitos("52 1 33 1234 5678")).toBe("3312345678");
    // Notación científica de Excel XML: nunca pega el exponente («9» / «8») al final del teléfono.
    expect(telefonoDeDiezDigitos("3.312345678E9")).toBe("3312345678");
    expect(telefonoDeDiezDigitos("3.31234567E9")).toBe("3312345670");
    expect(telefonoDeDiezDigitos("3.31234567E8")).toBeNull();
    expect(telefonoDeDiezDigitos("3312345678.0")).toBe("3312345678");
    // Dos teléfonos en una sola celda: toma el primero y conserva el segundo aparte.
    expect(extraerTelefonos("33 0000 1111-33 0000 2222")).toEqual({ principal: "3300001111", adicionales: ["3300002222"] });
    expect(extraerTelefonos("3300003333/ 3300004444")).toEqual({ principal: "3300003333", adicionales: ["3300004444"] });
    expect(telefonoDeDiezDigitos("331234567")).toBeNull();
    expect(telefonoDeDiezDigitos("N/A")).toBeNull();
    expect(telefonoDeDiezDigitos("")).toBeNull();
  });

  it("limpia valores de relleno y prefijos de colonia sin dañar «COL. DE TONALÁ»", () => {
    expect(esValorDeRelleno("N/A")).toBe(true);
    expect(esValorDeRelleno("s/n")).toBe(true);
    expect(esValorDeRelleno("Juárez 43")).toBe(false);
    expect(limpiarColonia("FRACC: JARDINES DE SAN RAFAEL")).toBe("JARDINES DE SAN RAFAEL");
    expect(limpiarColonia("FRAC: LAS PALMAS")).toBe("LAS PALMAS");
    expect(limpiarColonia("COL. COLINAS DE TONALA")).toBe("COLINAS DE TONALA");
    expect(limpiarColonia("COL. DE TONALÁ")).toBe("COL. DE TONALÁ");
    expect(limpiarColonia("N/A")).toBeUndefined();
  });

  it("el nombre: por partes o completo", () => {
    expect(nombreDelRenglon({ nombre: "Ana", apellidoPaterno: "López", apellidoMaterno: "Ruiz" }).displayName).toBe("Ana López Ruiz");
    expect(nombreDelRenglon({ nombreCompleto: "Ana López" })).toMatchObject({ displayName: "Ana López", firstName: "" });
    expect(nombreDelRenglon({}).displayName).toBe("");
  });

  it("la fecha de nacimiento: día/mes/año, AAAA-MM-DD o número de serie de Excel; la que no existe es error", () => {
    const hoy = new Date(Date.UTC(2026, 10, 21));
    expect(fechaDelRenglon("15/03/1990", hoy)).toEqual({ dia: 15, mes: 3, anio: 1990 });
    expect(fechaDelRenglon("1990-03-15", hoy)).toEqual({ dia: 15, mes: 3, anio: 1990 });
    expect(fechaDelRenglon("5-7-85", hoy)).toEqual({ dia: 5, mes: 7, anio: 1985 });
    expect(fechaDelRenglon("5.7.05", hoy)).toEqual({ dia: 5, mes: 7, anio: 2005 });
    expect(fechaDelRenglon("32947", hoy)).toEqual({ dia: 15, mes: 3, anio: 1990 });
    expect(fechaDelRenglon("31/02/1990", hoy)).toBe("invalida");
    expect(fechaDelRenglon("1985", hoy)).toBe("invalida");
    expect(fechaDelRenglon("01/01/2030", hoy)).toBe("invalida");
    expect(fechaDelRenglon("ayer", hoy)).toBe("invalida");
    expect(fechaDelRenglon(undefined, hoy)).toBeNull();
  });

  it("latitud y longitud: en dos columnas o en una; con coma decimal; lo que no se entiende es error", () => {
    expect(coordenadasDelRenglon({ latitud: "20.62", longitud: "-103.24" })).toEqual({ lat: 20.62, lng: -103.24 });
    expect(coordenadasDelRenglon({ latitud: "20,62", longitud: "-103,24" })).toEqual({ lat: 20.62, lng: -103.24 });
    expect(coordenadasDelRenglon({ coordenadas: "20.62, -103.24" })).toEqual({ lat: 20.62, lng: -103.24 });
    expect(coordenadasDelRenglon({ latitud: "20.62" })).toBe("invalida");
    expect(coordenadasDelRenglon({ latitud: "norte", longitud: "-103" })).toBe("invalida");
    expect(coordenadasDelRenglon({ latitud: "120", longitud: "-103" })).toBe("invalida");
    expect(coordenadasDelRenglon({})).toBeNull();
  });

  it("la sección: un entero positivo, aunque diga «Sección»", () => {
    expect(seccionDelRenglon("2704")).toBe(2704);
    expect(seccionDelRenglon("Sección 2704")).toBe(2704);
    expect(seccionDelRenglon("27.5")).toBe("invalida");
    expect(seccionDelRenglon("dos")).toBe("invalida");
    expect(seccionDelRenglon(undefined)).toBeNull();
  });

  it("el mismo teléfono dos veces en el archivo o entre hojas distintas", () => {
    const repetidos = repetidosEnElArchivo([
      { renglon: 2, datos: { telefono: "3312345678" } },
      { renglon: 3, datos: { telefono: "+52 33 1234 5678" } },
      { renglon: 4, datos: { telefono: "3399999999" } },
      { renglon: 5, datos: { telefono: "33-1234-5678" } },
      { renglon: 6, datos: {} }
    ]);
    expect([...repetidos.entries()]).toEqual([[3, 2], [5, 2]]);

    const entreHojas = repetidosConHoja([
      { renglon: 5, hoja: "Hoja 1", datos: { telefono: "3312345678" } },
      { renglon: 5, hoja: "Hoja 2", datos: { telefono: "3312345678" } }
    ]);
    expect(entreHojas.get("Hoja 2#5")).toEqual({ renglon: 5, hoja: "Hoja 1" });
  });
});
