import { describe, expect, it } from "vitest";

import {
  aclaroGuardarRepetido,
  coloniaParaMensaje,
  EJEMPLO_DE_VISTA_PREVIA,
  esComandoBaja,
  esCumpleanosHoy,
  estaEnHorarioPermitido,
  extraerAccionSolicitud,
  extraerCodigoVinculacion,
  extraerRespuestaConfirmacion,
  extraerSlugRegistro,
  extraerSlugUnirme,
  fechaConmemorativaValida,
  horaDeEnvioValida,
  HORA_MAXIMA_DE_ENVIO,
  HORA_MINIMA_DE_ENVIO,
  interpretarConReglas,
  jidATelefono,
  MARCADORES_POR_TIPO,
  municipioParaMensaje,
  nombreDeSolicitudValido,
  nombreParaSaludo,
  quitarDatosDeContacto,
  REGLAS_POR_OMISION,
  renderizarPlantilla,
  resumenDeAgenda,
  resumenDeStock,
  revisarMarcadores,
  separarNombreYCorreo,
  siguienteMomentoPermitido,
  telefonoAJidBaileys,
  telefonoNacional10,
  telefonoParaMeta,
  TOPE_DE_CAMPANA,
  variantesDeTelefono,
  usaMarcador,
  vistaPrevia,
  vistaPreviaSinDatos,
  type TipoDeMensaje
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

/** Error de revisarMarcadores, o "" si la plantilla pasa. */
const errorDe = (plantilla: string, tipo: TipoDeMensaje) => {
  const r = revisarMarcadores(plantilla, tipo);
  return r.ok ? "" : r.error;
};

describe("marcadores de cada tipo de mensaje", () => {
  it("cada tipo tiene su lista, con etiqueta corta y ejemplo", () => {
    const claves = (tipo: TipoDeMensaje) => MARCADORES_POR_TIPO[tipo].map((m) => m.clave);
    expect(claves("campana")).toEqual(["nombre", "nombre_completo", "municipio", "colonia"]);
    expect(claves("cumpleanos")).toEqual(["nombre", "nombre_completo", "municipio", "colonia"]);
    expect(claves("fecha_conmemorativa")).toEqual(["nombre", "nombre_completo", "municipio", "colonia"]);
    expect(claves("agenda_diaria")).toEqual(["nombre", "nombre_completo", "resumen", "enlace"]);
    expect(claves("stock_bajo")).toEqual(["nombre", "nombre_completo", "municipio", "resumen", "enlace"]);
    expect(claves("incidencias_rezagadas")).toEqual(["nombre", "nombre_completo", "resumen", "enlace"]);
    expect(MARCADORES_POR_TIPO.campana.map((m) => m.etiqueta)).toEqual(["Nombre", "Nombre completo", "Municipio", "Colonia"]);
    for (const lista of Object.values(MARCADORES_POR_TIPO)) {
      for (const m of lista) expect(m.ejemplo).toBe(EJEMPLO_DE_VISTA_PREVIA[m.clave]);
    }
  });
});

describe("revisarMarcadores", () => {
  it("acepta marcadores bien escritos, con mayúsculas, acentos o espacios dentro de las llaves", () => {
    expect(revisarMarcadores("¡Hola, {{nombre}}! Saludos a {{colonia}} en {{municipio}}.", "campana")).toEqual({ ok: true });
    expect(revisarMarcadores("{{Nombre}}, te invitamos", "campana")).toEqual({ ok: true });
    expect(revisarMarcadores("{{NOMBRE}} {{ nombre_completo }} {{Nómbre}}", "cumpleanos")).toEqual({ ok: true });
    expect(revisarMarcadores("Texto sin marcadores.", "fecha_conmemorativa")).toEqual({ ok: true });
  });

  it("rechaza la llave sencilla y sugiere la forma correcta", () => {
    expect(errorDe("Hola {Nombre}, te invitamos", "campana")).toBe("El marcador {Nombre} no existe. Usa {{nombre}}.");
    expect(errorDe("Hola {nombre}, te saluda el equipo.", "campana")).toBe("El marcador {nombre} no existe. Usa {{nombre}}.");
  });

  it("rechaza {{nombre completo}} con espacio y sugiere {{nombre_completo}}", () => {
    expect(errorDe("Hola {{nombre completo}}", "campana")).toBe("El marcador {{nombre completo}} no existe. Usa {{nombre_completo}}.");
  });

  it("rechaza un marcador que no existe y dice cuáles sirven", () => {
    expect(errorDe("Hola {{nombre}} {{apellido}}", "campana")).toBe(
      "El marcador {{apellido}} no existe. Puedes usar: {{nombre}}, {{nombre_completo}}, {{municipio}} y {{colonia}}."
    );
    // Si se parece a uno que sirve, lo sugiere.
    expect(errorDe("Hola {{nombr}}", "campana")).toBe("El marcador {{nombr}} no existe. Usa {{nombre}}.");
  });

  it("rechaza un marcador que existe pero no sirve en ese tipo de mensaje", () => {
    expect(errorDe("Buenos días, {{nombre}}, de {{colonia}}", "agenda_diaria")).toBe(
      "En este mensaje no se puede usar {{colonia}}. Puedes usar: {{nombre}}, {{nombre_completo}}, {{resumen}} y {{enlace}}."
    );
    expect(errorDe("Hola {{Colonia}}", "agenda_diaria")).toContain("{{Colonia}}");
    expect(errorDe("Hola {{enlace}}", "campana")).toContain("En este mensaje no se puede usar {{enlace}}.");
  });

  it("rechaza llaves sin cerrar, sin abrir, de más o vacías", () => {
    expect(errorDe("Hola {{nombre, te invitamos", "campana")).toBe("Al marcador {{nombre le falta cerrar con }}. Usa {{nombre}}.");
    expect(errorDe("Hola {{nombre}, te invitamos", "campana")).toBe("Al marcador {{nombre} le falta cerrar con }}. Usa {{nombre}}.");
    expect(errorDe("Hola nombre}}, te invitamos", "campana")).toBe("Al marcador nombre}} le falta abrir con {{. Usa {{nombre}}.");
    expect(errorDe("Hola {{{nombre}}}", "campana")).toBe("El marcador {{{nombre}}} tiene llaves de más. Usa {{nombre}}.");
    expect(errorDe("Hola {{}}", "campana")).toContain("llaves vacías");
    expect(errorDe("Hola {{", "campana")).toContain("le falta cerrar con }}");
    expect(errorDe("Hola { amigos", "campana")).toContain("llave suelta");
  });

  it("todas las plantillas que vienen de fábrica pasan la revisión con su tipo", () => {
    for (const regla of REGLAS_POR_OMISION) {
      expect(revisarMarcadores(regla.messageTemplate, regla.kind), regla.name).toEqual({ ok: true });
    }
  });
});

describe("renderizarPlantilla y vistaPrevia", () => {
  it("busca la clave sin importar mayúsculas ni acentos", () => {
    expect(renderizarPlantilla("{{Nombre}}, te invitamos al evento", { nombre: "Ana" })).toBe("Ana, te invitamos al evento");
    expect(renderizarPlantilla("Hola {{NOMBRE}} de {{Municipio}}", { nombre: "Ana", municipio: "Tonalá" })).toBe("Hola Ana de Tonalá");
    expect(renderizarPlantilla("Hola {{nómbre}}", { nombre: "Ana" })).toBe("Hola Ana");
  });

  it("limpia lo que deja un dato vacío", () => {
    expect(renderizarPlantilla("¡Hola, {{nombre}}!", { nombre: "" })).toBe("¡Hola!");
    expect(renderizarPlantilla("¡Hola, {{nombre}}! Te saludamos", { nombre: null })).toBe("¡Hola! Te saludamos");
    expect(renderizarPlantilla("Vecino de la colonia {{colonia}}.", { colonia: "" })).toBe("Vecino de la colonia.");
    expect(renderizarPlantilla("Aviso de Logística ({{municipio}}): {{resumen}}.", { municipio: "", resumen: "3 lonas" })).toBe(
      "Aviso de Logística: 3 lonas."
    );
    expect(renderizarPlantilla("{{nombre}}, te invitamos al evento", { nombre: undefined })).toBe("Te invitamos al evento");
    expect(renderizarPlantilla("Hola {{nombre}} {{apellido}}, de {{colonia}}.", { nombre: "María José" })).toBe(
      "Hola María José, de."
    );
    expect(renderizarPlantilla("Buenos días, {{nombre}}. Tienes pendientes", { nombre: "Ma." })).toBe(
      "Buenos días, Ma. Tienes pendientes"
    );
    expect(renderizarPlantilla("Hola  {{nombre}}\nSegundo renglón", { nombre: "MARIA  GUADALUPE" })).toBe(
      "Hola MARIA GUADALUPE\nSegundo renglón"
    );
  });

  it("no toca lo que el admin escribió bien: emoticones y puntos suspensivos", () => {
    expect(renderizarPlantilla("Gracias, {{nombre}} :) Te esperamos...", { nombre: "Ana" })).toBe("Gracias, Ana :) Te esperamos...");
  });

  it("las plantillas de fábrica no cambian cuando todos sus datos vienen llenos", () => {
    for (const regla of REGLAS_POR_OMISION) {
      const directo = regla.messageTemplate.replace(/\{\{(\w+)\}\}/g, (_m, clave: string) => EJEMPLO_DE_VISTA_PREVIA[clave] ?? "");
      expect(renderizarPlantilla(regla.messageTemplate, EJEMPLO_DE_VISTA_PREVIA), regla.name).toBe(directo);
    }
  });

  it("la vista previa arma el mensaje con datos de ejemplo", () => {
    expect(vistaPrevia("¡Hola, {{Nombre}}! Saludos a la colonia {{colonia}} de {{municipio}}.")).toBe(
      "¡Hola, María! Saludos a la colonia Centro de Tonalá."
    );
    expect(vistaPrevia("{{nombre_completo}}: {{resumen}} en {{enlace}}")).toBe("María López Hernández: 2 visitas para hoy en https://…/equipo");
  });

  it("la vista previa de Logística y de la agenda enseña un resumen y un enlace como los que de verdad salen", () => {
    const logistica = vistaPrevia("Aviso de Logística ({{municipio}}): {{resumen}}. Revísalo en {{enlace}}", "stock_bajo");
    expect(logistica).toBe("Aviso de Logística (Tonalá): Despensa en Bodega Centro tiene 3 unidad(es) (mínimo 5). Revísalo en https://…/logistica");
    expect(logistica).not.toContain("visitas");
    expect(vistaPrevia("Buenos días, {{nombre}}. Tienes {{resumen}}. Revísala en {{enlace}}", "agenda_diaria")).toBe(
      "Buenos días, María. Tienes 1 actividad(es) vencida(s) y 2 próxima(s) en las siguientes 24 h. Revísala en https://…/equipo"
    );
    // El motor y la vista previa arman el resumen con las mismas funciones.
    expect(resumenDeAgenda(3, 0)).toBe("3 actividad(es) vencida(s) y 0 próxima(s) en las siguientes 24 h");
    expect(resumenDeStock({ nombre: "Lonas", bodega: "Bodega Norte", cantidad: 2, minimo: 10 })).toBe("Lonas en Bodega Norte tiene 2 unidad(es) (mínimo 10)");
  });

  it("enseña cómo le llega a quien no tiene colonia o municipio registrados", () => {
    expect(usaMarcador("Hola {{Colonia}}", "colonia")).toBe(true);
    expect(usaMarcador("Hola {colonia}", "colonia")).toBe(false);
    expect(vistaPreviaSinDatos("Hola {{nombre}}, vecina de {{colonia}}.")).toEqual({ faltan: ["colonia"], texto: "Hola María, vecina de." });
    expect(vistaPreviaSinDatos("Hola {{nombre}}, vecino de la colonia {{colonia}} en {{municipio}}.")).toEqual({
      faltan: ["colonia", "municipio"],
      texto: "Hola María, vecino de la colonia en."
    });
    expect(vistaPreviaSinDatos("Hola {{nombre}}")).toBeNull();
    // En la agenda no hay colonia: no se enseña nada de más.
    expect(vistaPreviaSinDatos("Hola {{nombre}} de {{colonia}}", "agenda_diaria")).toBeNull();
  });
});

describe("nombres, colonias y municipios en un mensaje", () => {
  it("nombreParaSaludo toma el nombre de pila de la cuenta, sin títulos ni punto final", () => {
    expect(nombreParaSaludo("Lic. Ana López")).toBe("Ana");
    expect(nombreParaSaludo("Ma. Guadalupe Torres")).toBe("Ma. Guadalupe");
    expect(nombreParaSaludo("J. Jesús Pérez")).toBe("J. Jesús");
    expect(nombreParaSaludo("José Luis Hernández")).toBe("José");
    expect(nombreParaSaludo("  maría  ")).toBe("maría");
    expect(nombreParaSaludo("Dra.")).toBe("Dra");
    expect(nombreParaSaludo("")).toBe("");
    expect(nombreParaSaludo("ING ROBERTO SALAS")).toBe("ROBERTO");
    expect(nombreParaSaludo("Sra. Doña Rosa Pérez")).toBe("Rosa");
    expect(nombreParaSaludo("Ma. de la Luz Ramírez")).toBe("Ma. de la Luz");
    expect(nombreParaSaludo("Lic.Ana")).toBe("Ana");
    expect(nombreParaSaludo("Fco.")).toBe("Fco");
  });

  it("coloniaParaMensaje deja vacío lo que es relleno", () => {
    expect(coloniaParaMensaje("Por identificar")).toBe("");
    expect(coloniaParaMensaje("POR IDENTIFICAR")).toBe("");
    expect(coloniaParaMensaje("Centro")).toBe("Centro");
    expect(coloniaParaMensaje("  Loma   Dorada ")).toBe("Loma Dorada");
    for (const relleno of ["Sin colonia", "Desconocida", "N/A", "NA", "-", ".", "0", null, undefined, ""]) {
      expect(coloniaParaMensaje(relleno), String(relleno)).toBe("");
    }
  });

  it("coloniaParaMensaje también deja vacíos los rellenos del importador y los que traen punto al final", () => {
    for (const relleno of ["S/N", "s/n", "Ninguno", "No tiene", "Por identificar.", "sin datos", "Sin nombre", "null", "Ninguna!"]) {
      expect(coloniaParaMensaje(relleno), relleno).toBe("");
    }
    expect(coloniaParaMensaje("Las Pintas")).toBe("Las Pintas");
    expect(coloniaParaMensaje("Nápoles")).toBe("Nápoles");
  });

  it("municipioParaMensaje deja vacío el «General (estatal)»", () => {
    expect(municipioParaMensaje("General (estatal)", "general")).toBe("");
    expect(municipioParaMensaje("General (estatal)")).toBe("");
    expect(municipioParaMensaje("Tonalá", "municipio")).toBe("Tonalá");
    expect(municipioParaMensaje("Tonalá", "general")).toBe("");
    expect(municipioParaMensaje(null)).toBe("");
  });
});

describe("separarNombreYCorreo (solicitud por WhatsApp)", () => {
  it("quita el correo aunque venga con mayúsculas y lo devuelve en minúsculas", () => {
    expect(separarNombreYCorreo("Carlos Ruiz López\nCarlos@gmail.com")).toEqual({ nombre: "Carlos Ruiz López", correo: "carlos@gmail.com" });
    expect(separarNombreYCorreo("Ana Pérez ana.perez@Correo.com.mx")).toEqual({ nombre: "Ana Pérez", correo: "ana.perez@correo.com.mx" });
  });

  it("quita frases de relleno al inicio, en medio y al final", () => {
    expect(separarNombreYCorreo("Mi nombre es Carlos Ruiz y mi correo es carlos@gmail.com")).toEqual({
      nombre: "Carlos Ruiz",
      correo: "carlos@gmail.com"
    });
    expect(separarNombreYCorreo("Hola, buenas tardes. Me llamo Rosa María Díaz, correo: rosa@x.mx")).toEqual({
      nombre: "Rosa María Díaz",
      correo: "rosa@x.mx"
    });
    expect(separarNombreYCorreo("Soy Luis Gómez y")).toEqual({ nombre: "Luis Gómez", correo: "" });
  });

  it("quita despedidas, el celular y los emojis que la gente escribe junto a su nombre", () => {
    const nombreDe = (texto: string) => separarNombreYCorreo(texto).nombre;
    expect(nombreDe("Carlos Ruiz López, carlos@correo.com, gracias!")).toBe("Carlos Ruiz López");
    expect(nombreDe("Carlos Ruiz López carlos@correo.com Saludos")).toBe("Carlos Ruiz López");
    expect(nombreDe("Carlos Ruiz López\ncarlos@correo.com\nGracias 🙏")).toBe("Carlos Ruiz López");
    expect(nombreDe("Me llamo María de los Ángeles Peña y mi correo electrónico es MAngeles.Pena@Gmail.com, saludos")).toBe(
      "María de los Ángeles Peña"
    );
    expect(nombreDe("Carlos Ruiz López carlos@correo.com cel 3312345678")).toBe("Carlos Ruiz López");
    expect(separarNombreYCorreo("Me llamo José Ñúñez y mi email es JOSE@YAHOO.COM.MX gracias")).toEqual({
      nombre: "José Ñúñez",
      correo: "jose@yahoo.com.mx"
    });
    expect(nombreDe("Muchas gracias, Ana Telma Pérez, Tel.: 33 1234 5678, ana@x.mx 👍🏽")).toBe("Ana Telma Pérez");
  });

  it("nombreDeSolicitudValido pide dos palabras o más, sin @, de 3 a 120 caracteres", () => {
    expect(nombreDeSolicitudValido("Carlos Ruiz")).toBe(true);
    expect(nombreDeSolicitudValido("Carlos")).toBe(false);
    expect(nombreDeSolicitudValido("Carlos ruiz@x")).toBe(false);
    expect(nombreDeSolicitudValido("A B")).toBe(true);
    expect(nombreDeSolicitudValido(`Ana ${"x".repeat(120)}`)).toBe(false);
    // Con números no es un nombre (quedó un teléfono o una dirección).
    expect(nombreDeSolicitudValido("Carlos Ruiz 3312")).toBe(false);
  });
});

describe("validadores de reglas", () => {
  it("la hora de envío va de 8 a 20", () => {
    expect([HORA_MINIMA_DE_ENVIO, HORA_MAXIMA_DE_ENVIO, TOPE_DE_CAMPANA]).toEqual([8, 20, 5000]);
    expect(horaDeEnvioValida(7)).toBe(false);
    expect(horaDeEnvioValida(8)).toBe(true);
    expect(horaDeEnvioValida(20)).toBe(true);
    expect(horaDeEnvioValida(21)).toBe(false);
    expect(horaDeEnvioValida(9.5)).toBe(false);
  });

  it("la fecha conmemorativa tiene que existir; el 29 de febrero sí vale", () => {
    expect(fechaConmemorativaValida(31, 4)).toBe(false);
    expect(fechaConmemorativaValida(29, 2)).toBe(true);
    expect(fechaConmemorativaValida(30, 2)).toBe(false);
    expect(fechaConmemorativaValida(24, 12)).toBe(true);
    expect(fechaConmemorativaValida(1, 13)).toBe(false);
    expect(fechaConmemorativaValida(0, 1)).toBe(false);
  });
});
