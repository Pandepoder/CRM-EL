import { describe, expect, it } from "vitest";

import {
  construirUtilidadDesdeExcel,
  interpretarCantidadUtilidad,
  interpretarEstadoEntrega,
  interpretarFechaDePedido,
  interpretarMontoUtilidad,
  resumenInicialDeImportacion
} from "./utilidades-ciudadano";

describe("utilidades y apoyos del ciudadano", () => {
  it("interpreta cantidades enteras y conserva cantidades con texto libre en detalle", () => {
    expect(interpretarCantidadUtilidad("2")).toEqual({ cantidad: 2 });
    expect(interpretarCantidadUtilidad("1.0")).toEqual({ cantidad: 1 });
    expect(interpretarCantidadUtilidad("1000 abono")).toEqual({ cantidad: null, detalle: "Cantidad: 1000 abono" });
    expect(interpretarCantidadUtilidad(undefined)).toEqual({ cantidad: null });
  });

  it("interpreta montos con pesos, comas o espacios y conserva montos compuestos en detalle", () => {
    expect(interpretarMontoUtilidad("$3,000")).toEqual({ monto: 3000 });
    expect(interpretarMontoUtilidad("1500.0")).toEqual({ monto: 1500 });
    expect(interpretarMontoUtilidad("3 398")).toEqual({ monto: 3398 });
    expect(interpretarMontoUtilidad("4,578 / 2,620")).toEqual({ monto: null, detalle: "4,578 / 2,620" });
    expect(interpretarMontoUtilidad("3000 mas 1950 mas 1950")).toEqual({ monto: null, detalle: "3000 mas 1950 mas 1950" });
  });

  it("interpreta fechas de pedido válidas, descarta seriales corruptos y conserva texto humano", () => {
    const ok = interpretarFechaDePedido("2026-10-26");
    expect(ok.fecha?.toISOString().slice(0, 10)).toBe("2026-10-26");
    // Serial dañado de Excel (año fuera de rango como 20260): se descarta sin fallar ni ensuciar notas.
    expect(interpretarFechaDePedido("20260-11-05")).toEqual({ fecha: null });
    expect(interpretarFechaDePedido("08 de jullio")).toEqual({ fecha: null, detalle: "Fecha del pedido: 08 de jullio" });
  });

  it("clasifica el estado de entrega desde columnas y observaciones", () => {
    expect(interpretarEstadoEntrega("SI", undefined, "A DOMICILIO")).toBe("entregado");
    expect(interpretarEstadoEntrega("FISICO", "2500", undefined)).toBe("entregado");
    expect(interpretarEstadoEntrega("liquidado", "19900", undefined)).toBe("liquidado");
    expect(interpretarEstadoEntrega(undefined, undefined, "DEJO LIQUIDADO")).toBe("liquidado");
    expect(interpretarEstadoEntrega(undefined, "1700", undefined)).toBe("parcial");
    expect(interpretarEstadoEntrega(undefined, undefined, undefined)).toBe("pendiente");
  });

  it("construye la utilidad estructurada y el resumen inicial para cualquier objeto", () => {
    const u = construirUtilidadDesdeExcel(
      {
        producto: "TINACO + BASE",
        cantidad: "2",
        folio: "71",
        fechaPedido: "2026-10-26",
        costoTotal: "3500",
        entregado: "SI",
        nota: "A DOMICILIO"
      },
      "TINACOS OCT-26"
    );
    expect(u).toMatchObject({
      itemName: "TINACO + BASE",
      quantity: 2,
      folio: "71",
      totalCost: 3500,
      deliveryStatus: "entregado",
      notes: "A DOMICILIO",
      sourceSheet: "TINACOS OCT-26"
    });
    const nota = resumenInicialDeImportacion({
      utilidad: u,
      nota: "A DOMICILIO",
      telefonosAdicionales: ["3300002222"]
    });
    expect(nota).toContain("[TINACOS OCT-26] TINACO + BASE × 2");
    expect(nota).toContain("Folio 71");
    expect(nota).toContain("Entregado");
    expect(nota).toContain("Tel. adicional: 3300002222");

    // Un renglón sin columnas de producto devuelve null y deja la nota intacta.
    expect(construirUtilidadDesdeExcel({ nota: "Interesada en deporte" })).toBeNull();
    expect(resumenInicialDeImportacion({ utilidad: null, nota: "Interesada en deporte" })).toBe("Interesada en deporte");
  });
});
