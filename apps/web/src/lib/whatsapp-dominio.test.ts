import { describe, expect, it } from "vitest";

import {
  aclaroGuardarRepetido,
  esComandoBaja,
  esCumpleanosHoy,
  estaEnHorarioPermitido,
  extraerAccionSolicitud,
  extraerCodigoVinculacion,
  extraerRespuestaConfirmacion,
  extraerSlugRegistro,
  extraerSlugUnirme,
  interpretarConReglas,
  jidATelefono,
  quitarDatosDeContacto,
  renderizarPlantilla,
  siguienteMomentoPermitido,
  telefonoAJidBaileys,
  telefonoNacional10,
  telefonoParaMeta,
  variantesDeTelefono
} from "./whatsapp-dominio";

describe("whatsapp-dominio: teléfonos y JIDs", () => {
  it("normaliza JIDs de Baileys (521) y números nacionales a 10 dígitos", () => {
    expect(jidATelefono("5213312345678@s.whatsapp.net")).toBe("5213312345678");
    expect(telefonoNacional10("5213312345678@s.whatsapp.net")).toBe("3312345678");
    expect(telefonoNacional10("+52 33 1234-5678")).toBe("3312345678");
    expect(telefonoAJidBaileys("3312345678")).toBe("5213312345678@s.whatsapp.net");
    expect(telefonoParaMeta("3312345678")).toBe("523312345678");
    expect(variantesDeTelefono("5213312345678")).toEqual(["3312345678", "523312345678", "5213312345678"]);
  });
});

describe("whatsapp-dominio: cumpleaños y horarios en Jalisco", () => {
  it("detecta cumpleaños exacto y celebra el 29 de febrero el 28 en años no bisiestos", () => {
    const mayo14 = new Date(Date.UTC(2000, 4, 14));
    expect(esCumpleanosHoy(mayo14, new Date("2026-05-14T15:00:00Z"))).toBe(true);
    expect(esCumpleanosHoy(mayo14, new Date("2026-05-15T15:00:00Z"))).toBe(false);

    const feb29 = new Date(Date.UTC(2000, 1, 29));
    // 2026 no es bisiesto -> se felicita el 28 de febrero
    expect(esCumpleanosHoy(feb29, new Date("2026-02-28T16:00:00Z"))).toBe(true);
    // 2028 sí es bisiesto -> no el 28, sí el 29
    expect(esCumpleanosHoy(feb29, new Date("2028-02-28T16:00:00Z"))).toBe(false);
    expect(esCumpleanosHoy(feb29, new Date("2028-02-29T16:00:00Z"))).toBe(true);
  });

  it("respeta horario silencioso nocturno y deja pasar emergencias", () => {
    const prefs = { silencioInicio: 21, silencioFin: 8 };
    // 23:00 en Jalisco (UTC-6 = 05:00 UTC del día siguiente)
    const madrugadaJalisco = new Date("2026-06-10T05:00:00Z");
    // 10:00 en Jalisco (16:00 UTC)
    const mananaJalisco = new Date("2026-06-10T16:00:00Z");

    expect(estaEnHorarioPermitido(madrugadaJalisco, prefs, false)).toBe(false);
    expect(estaEnHorarioPermitido(madrugadaJalisco, prefs, true)).toBe(true);
    expect(estaEnHorarioPermitido(mananaJalisco, prefs, false)).toBe(true);
  });

  it("renderiza plantillas con variables y limpia huecos vacíos", () => {
    expect(renderizarPlantilla("Hola {{nombre}} de {{municipio}}", { nombre: "María", municipio: "Tonalá" })).toBe(
      "Hola María de Tonalá"
    );
    expect(renderizarPlantilla("Hola {{nombre}} {{colonia}}", { nombre: "Luis", colonia: null })).toBe("Hola Luis");
  });
});

describe("whatsapp-dominio: comandos rápidos e intérprete determinista", () => {
  it("reconoce baja, vinculación, confirmaciones, slugs y aprobaciones", () => {
    expect(esComandoBaja("BAJA")).toBe(true);
    expect(esComandoBaja("stop!")).toBe(true);
    expect(esComandoBaja("Hola")).toBe(false);

    expect(extraerCodigoVinculacion("VINCULAR 482910")).toBe("482910");
    expect(extraerCodigoVinculacion("vincular-123456")).toBe("123456");
    expect(extraerCodigoVinculacion("vincular 123")).toBeNull();

    expect(extraerRespuestaConfirmacion("Sí")).toBe("si");
    expect(extraerRespuestaConfirmacion("Cancelar")).toBe("no");
    expect(extraerRespuestaConfirmacion("hola")).toBeNull();

    expect(extraerSlugRegistro("REGISTRO-ana-perez")).toBe("ana-perez");
    expect(extraerSlugUnirme("UNIRME-lider-centro")).toBe("lider-centro");
    expect(extraerAccionSolicitud("APROBAR a1b2c3d4")).toEqual({ accion: "aprobar", prefijoId: "a1b2c3d4" });
  });

  it("extrae datos de ciudadano, cumpleaños, municipio y apoyo desde un mensaje de equipo", () => {
    const r = interpretarConReglas(
      "Alta María Pérez López, tel 3312345678, calle Hidalgo 45, col. Centro, Tonalá, sección 2410, cumple 14 de mayo, quiere un tinaco",
      true
    );
    expect(r.intencion).toBe("crear_ciudadano");
    expect(r.entidades.nombre).toBe("María");
    expect(r.entidades.apellidoPaterno).toBe("Pérez");
    expect(r.entidades.apellidoMaterno).toBe("López");
    expect(r.entidades.telefono).toBe("3312345678");
    expect(r.entidades.municipio).toBe("Tonalá");
    expect(r.entidades.seccion).toBe(2410);
    expect(r.entidades.diaNacimiento).toBe(14);
    expect(r.entidades.mesNacimiento).toBe(5);
    expect(r.entidades.articuloApoyo).toBe("Tinaco");
  });

  it("clasifica incidencias urgentes y comandos de equipo/ciudadano", () => {
    const inc = interpretarConReglas("Emergencia fuga de agua en Tlaquepaque", true);
    expect(inc.intencion).toBe("registrar_incidencia");
    expect(inc.urgencia).toBe("emergencia");
    expect(inc.entidades.municipio).toBe("San Pedro Tlaquepaque");

    expect(interpretarConReglas("/agenda", true).intencion).toBe("consultar_agenda");
    expect(interpretarConReglas("/invitar", true).intencion).toBe("invitar_brigadista");
    expect(interpretarConReglas("4", false).intencion).toBe("hablar_con_humano");
    expect(interpretarConReglas("1", false).intencion).toBe("auto_registro");
  });

  it("evita falsos positivos en calles con fechas, colonias con 'En…', teléfonos en pares y saludos con reporte", () => {
    // Calle 5 de Mayo NO se confunde con cumpleaños; colonia Encino no se trunca; teléfono en pares 33 12 34 56 78 sí se lee
    const alta = interpretarConReglas(
      "Registrar a Doña Lupita Gómez, tel 33 12 34 56 78, calle 5 de Mayo 120, col. Encino, Tonalá, pide 2 tinacos folio T-45",
      true
    );
    expect(alta.intencion).toBe("crear_ciudadano");
    expect(alta.entidades.nombre).toBe("Lupita");
    expect(alta.entidades.apellidoPaterno).toBe("Gómez");
    expect(alta.entidades.telefono).toBe("3312345678");
    expect(alta.entidades.domicilio).toBe("calle 5 de Mayo 120");
    expect(alta.entidades.colonia).toBe("Encino");
    expect(alta.entidades.diaNacimiento).toBeUndefined();
    expect(alta.entidades.articuloApoyo).toBe("Tinaco");
    expect(alta.entidades.cantidadApoyo).toBe(2);
    expect(alta.entidades.folioApoyo).toBe("T-45");

    // Ciudadano que saluda y reporta en la misma frase NO se pierde como saludo
    const fuga = interpretarConReglas("Hola buenas tardes, hay una fuga de agua en Zapopan", false);
    expect(fuga.intencion).toBe("registrar_incidencia");
    expect(fuga.entidades.categoriaIncidencia).toBe("fuga_agua");
    expect(fuga.entidades.municipio).toBe("Zapopan");

    // Ciudadano que responde solo "2" o "3" marca descripcion faltante para que el bot le pregunte
    expect(interpretarConReglas("2", false).camposFaltantes).toContain("descripcion");
    expect(interpretarConReglas("3", false).camposFaltantes).toContain("descripcion");

    // Confirmaciones con emojis, puntuación y frase de teléfono repetido
    expect(extraerRespuestaConfirmacion("👍")).toBe("si");
    expect(extraerRespuestaConfirmacion("Sí!")).toBe("si");
    expect(extraerRespuestaConfirmacion("❌")).toBe("no");
    expect(extraerCodigoVinculacion("VINCULAR 482910.")).toBe("482910");
    expect(aclaroGuardarRepetido("Alta Ana Ruiz 3311223344 Tonalá guardar aunque se repita")).toBe(true);
  });
});

describe("quitarDatosDeContacto", () => {
  it("quita teléfonos en cualquier formato, correos y el domicilio reconocido", () => {
    const dom = { domicilio: "calle Hidalgo 12" };
    expect(quitarDatosDeContacto("pide poda 33 1234 5678 calle Hidalgo 12", dom)).toBe("pide poda [teléfono] [domicilio]");
    expect(quitarDatosDeContacto("(33) 1234-5678 urgente")).toBe("[teléfono] urgente");
    expect(quitarDatosDeContacto("+52 1 33-1234-5678 y ana@x.com")).toBe("[teléfono] y [correo]");
    expect(quitarDatosDeContacto("tel 3312345678.")).toBe("tel [teléfono].");
  });

  it("deja en paz números que no son teléfonos", () => {
    expect(quitarDatosDeContacto("folio 12345 sección 2410, 3 tinacos")).toBe("folio 12345 sección 2410, 3 tinacos");
  });
});

describe("siguienteMomentoPermitido y palabras de baja", () => {
  it("de noche pasa a las 8 de la mañana en Jalisco; de día se queda igual", () => {
    // 23:30 en Jalisco (UTC-6) = 05:30 UTC del día siguiente.
    const noche = new Date("2026-12-22T05:30:00Z");
    expect(siguienteMomentoPermitido(noche).toISOString()).toBe("2026-12-22T14:00:00.000Z");
    const dia = new Date("2026-12-22T18:15:00Z");
    expect(siguienteMomentoPermitido(dia)).toEqual(dia);
  });

  it("CANCELAR y «no más mensajes» son baja", () => {
    expect(esComandoBaja("CANCELAR")).toBe(true);
    expect(esComandoBaja("No más mensajes")).toBe(true);
    expect(esComandoBaja("cancelar mi cita de mañana")).toBe(false);
  });
});
