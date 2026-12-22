import "dotenv/config";

import crypto from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ActorContext } from "@tonala/shared/auth";
import { huellaDeTelefono, schema } from "@tonala/shared/database";

import type * as AyudantesApi from "@/lib/api-helpers";

import { crearBaseDesechable } from "./base-desechable";
import { crearEstructuraDePrueba, type EstructuraDePrueba, type Persona } from "./estructura-de-prueba";

/**
 * Integración completa de WhatsApp automatizado (`0032_whatsapp_automatizado.sql`):
 * - matriz de 6 perfiles (401 sin sesión, 403 roles sin permiso, 404 fuera de alcance, aislamiento municipal);
 * - cifrado en reposo de mensajes nuevos y teléfonos;
 * - vinculación segura con código de 6 dígitos y alta conversacional de ciudadano + apoyo;
 * - auto-registro ciudadano sin oráculo y baja inmediata (`BAJA`);
 * - creación de cuenta + activación de 1 solo uso (`/api/public/activar-cuenta`);
 * - cumpleaños automático idempotente (1 vez al año);
 * - restricciones `CHECK NOT VALID` de la migración 0032.
 */

const sesion: { actor: ActorContext | null } = { actor: null };
vi.mock("@/lib/api-helpers", async (importarOriginal) => {
  const original = await importarOriginal<typeof AyudantesApi>();
  return { ...original, actorFromSession: async () => sesion.actor };
});

let base: Awaited<ReturnType<typeof crearBaseDesechable>>;
let x: EstructuraDePrueba;
const db = async () => (await import("@/lib/db-client")).getDatabaseClient();

function como(p: Persona | null) {
  sesion.actor = p ? x.actor(p) : null;
}

describe("WhatsApp automatizado: permisos, privacidad, bot, alertas y migración 0032", () => {
  let convTonalaId = "";
  let convZapopanId = "";
  let contactoTonalaId = "";
  let tonalaId = "";
  let zapopanId = "";

  beforeAll(async () => {
    base = await crearBaseDesechable("whatsapp");
    x = await crearEstructuraDePrueba(await db());

    const cliente = await db();
    const munis = await cliente.select({ id: schema.municipalities.id, name: schema.municipalities.name }).from(schema.municipalities);
    tonalaId = munis.find((m) => m.name === "Tonalá")!.id;
    zapopanId = munis.find((m) => m.name === "Zapopan")!.id;

    contactoTonalaId = crypto.randomUUID();
    const contactoZapopanId = crypto.randomUUID();

    await cliente.insert(schema.contacts).values([
      {
        id: contactoTonalaId,
        displayName: "Sofía Vecina Tonalá",
        firstName: "Sofía",
        phone: "3311002200",
        phoneHash: huellaDeTelefono("3311002200"),
        birthDate: new Date(Date.UTC(1990, 4, 14)),
        birthYearKnown: true,
        municipality: "Tonalá",
        municipalityId: tonalaId,
        createdByUserId: x.u.L1,
        actualContactUserId: x.u.L1,
        createdAt: new Date(),
        whatsappOptIn: true
      },
      {
        id: contactoZapopanId,
        displayName: "Pedro Vecino Zapopan",
        firstName: "Pedro",
        phone: "3322003300",
        phoneHash: huellaDeTelefono("3322003300"),
        municipality: "Zapopan",
        municipalityId: zapopanId,
        createdByUserId: x.u.AZ,
        actualContactUserId: x.u.AZ,
        createdAt: new Date(),
        whatsappOptIn: true
      }
    ]);

    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");
    const r1 = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3311002200",
      text: "Hola, necesito información secreta de mi calle Hidalgo 99",
      providerMessageId: "test-msg-t1",
      modoSimulacion: true
    });
    convTonalaId = r1.conversationId;

    const r2 = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3322003300",
      text: "Hola desde Zapopan",
      providerMessageId: "test-msg-z1",
      modoSimulacion: true
    });
    convZapopanId = r2.conversationId;
  }, 120_000);

  afterAll(async () => {
    await base?.borrar();
  });

  it("cifra el contenido en inbox_messages y garantiza idempotencia por providerMessageId", async () => {
    const cliente = await db();
    const { rows } = await cliente.execute<{ content: string; content_encrypted: string }>(sql`
      SELECT content, content_encrypted FROM inbox_messages WHERE provider_message_id = 'test-msg-t1' LIMIT 1
    `);
    expect(rows[0]?.content).toBe("[cifrado]");
    expect(rows[0]?.content_encrypted).not.toContain("Hidalgo 99");

    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");
    const dup = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3311002200",
      text: "duplicado",
      providerMessageId: "test-msg-t1",
      modoSimulacion: true
    });
    expect(dup.duplicado).toBe(true);
  });

  it("matriz de 6 perfiles: 401 sin sesión, 403 a capturista/brigadista y 404 fuera de alcance", async () => {
    const rutaConsulta = await import("../app/api/whatsapp/conversaciones/consulta/route");
    const rutaHilo = await import("../app/api/whatsapp/conversaciones/[id]/route");
    const rutaCuenta = await import("../app/api/whatsapp/cuenta/route");

    const postConsulta = () =>
      rutaConsulta.POST(new Request("http://localhost/api/whatsapp/conversaciones/consulta", { method: "POST", body: "{}" }));

    // Sin sesión -> 401
    como(null);
    expect((await postConsulta()).status).toBe(401);
    expect((await rutaCuenta.GET()).status).toBe(401);

    // Capturista (K1) y brigadista (M1) -> 403
    for (const rol of ["K1", "M1"] as const) {
      como(rol);
      expect((await postConsulta()).status).toBe(403);
      expect((await rutaCuenta.GET()).status).toBe(403);
    }

    // Líder L1 ve la conversación de su ciudadana (Tonalá), pero recibe 404 para Zapopan y UUID inválido
    como("L1");
    const listaL1 = (await (await postConsulta()).json()) as { items: Array<{ id: string }> };
    expect(listaL1.items.map((i) => i.id)).toContain(convTonalaId);
    expect(listaL1.items.map((i) => i.id)).not.toContain(convZapopanId);
    expect((await rutaHilo.GET(new Request("http://localhost"), { params: Promise.resolve({ id: convZapopanId }) })).status).toBe(404);
    expect((await rutaHilo.GET(new Request("http://localhost"), { params: Promise.resolve({ id: "no-es-uuid" }) })).status).toBe(404);
    // Líder no toca la cuenta ni campañas
    expect((await rutaCuenta.GET()).status).toBe(403);

    // Otra dirección en Tonalá (DB) NO ve la conversación de L1 (404)
    como("DB");
    expect((await rutaHilo.GET(new Request("http://localhost"), { params: Promise.resolve({ id: convTonalaId }) })).status).toBe(404);

    // Admin Zapopan (AZ) NO ve Tonalá (404) pero SÍ ve Zapopan (200)
    como("AZ");
    expect((await rutaHilo.GET(new Request("http://localhost"), { params: Promise.resolve({ id: convTonalaId }) })).status).toBe(404);
    expect((await rutaHilo.GET(new Request("http://localhost"), { params: Promise.resolve({ id: convZapopanId }) })).status).toBe(200);

    // Maestro (MA) ve ambas y deja master.view en auditoría
    como("MA");
    const rMaestro = await rutaHilo.GET(new Request("http://localhost"), { params: Promise.resolve({ id: convTonalaId }) });
    expect(rMaestro.status).toBe(200);
    const cliente = await db();
    const logs = await cliente
      .select({ action: schema.auditLogs.action })
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.entityId, contactoTonalaId));
    expect(logs.some((l) => l.action === "master.view")).toBe(true);
  });

  it("vincula cuenta con código de 6 dígitos y registra ciudadano + apoyo tras confirmar SI", async () => {
    const rutaVincular = await import("../app/api/whatsapp/vincular/route");
    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");

    como("AT");
    const rCod = await rutaVincular.POST();
    expect(rCod.status).toBe(201);
    const { codigo } = (await rCod.json()) as { codigo: string };
    expect(codigo).toMatch(/^\d{6}$/);

    // El admin manda VINCULAR desde su WhatsApp
    const rVinc = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3399887766",
      text: `VINCULAR ${codigo}`,
      modoSimulacion: true
    });
    expect(rVinc.respuesta).toContain("vinculado");

    // Ahora dicta un ciudadano + tinaco
    const rAlta = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3399887766",
      text: "Alta Carlos Mendoza Ruiz, tel 3388776655, calle Juárez 12, col. Centro, Tonalá, quiere un tinaco",
      modoSimulacion: true
    });
    expect(rAlta.intencion).toBe("crear_ciudadano");
    expect(rAlta.respuesta).toContain("SI");

    // Confirma SI -> guarda en contacts + contact_utilities
    const rConf = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3399887766",
      text: "SI",
      modoSimulacion: true
    });
    expect(rConf.respuesta).toContain("Registré al ciudadano");
    expect(rConf.respuesta).toContain("Tinaco");

    const cliente = await db();
    const [creado] = await cliente
      .select({ id: schema.contacts.id, origin: schema.contacts.origin })
      .from(schema.contacts)
      .where(eq(schema.contacts.phoneHash, huellaDeTelefono("3388776655")!))
      .limit(1);
    expect(creado?.origin).toBe("whatsapp");

    const utilidades = await cliente
      .select({ itemName: schema.contactUtilities.itemName })
      .from(schema.contactUtilities)
      .where(eq(schema.contactUtilities.contactId, creado!.id));
    expect(utilidades[0]?.itemName).toBe("Tinaco");
  });

  it("auto-registro ciudadano no actúa como oráculo y BAJA bloquea envíos futuros", async () => {
    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");
    const { encolarMensajeWhatsapp } = await import("@/lib/whatsapp-servicio");

    await procesarMensajeEntranteWhatsapp({ fromPhone: "3311002200", text: "1", modoSimulacion: true });
    const rReg = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3311002200",
      text: "Otro Nombre, Centro, Tonalá",
      modoSimulacion: true
    });
    expect(rReg.respuesta).toContain("Gracias por registrarte");
    expect(rReg.respuesta).not.toContain("Sofía");

    const rBaja = await procesarMensajeEntranteWhatsapp({
      fromPhone: "3311002200",
      text: "BAJA",
      modoSimulacion: true
    });
    expect(rBaja.intencion).toBe("baja");

    const intento = await encolarMensajeWhatsapp({
      telefono: "3311002200",
      mensaje: "Campaña posterior",
      idempotencyKey: `test-optout-${crypto.randomUUID()}`,
      contactId: contactoTonalaId
    });
    expect(intento.encolado).toBe(false);
  });

  it("activación de cuenta por token es de un solo uso y cumpleaños no se duplica", async () => {
    const { asegurarReglasPorOmision, crearEnlaceActivacionCuenta, procesarReglasProgramadas } = await import("@/lib/whatsapp-servicio");
    const rutaActivar = await import("../app/api/public/activar-cuenta/route");

    const enlace = await crearEnlaceActivacionCuenta(x.u.M1, x.u.MA);
    const token = new URL(enlace).searchParams.get("token")!;

    const r1 = await rutaActivar.POST(
      new Request("http://localhost/api/public/activar-cuenta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password: "nueva-clave-segura" })
      })
    );
    expect(r1.status).toBe(200);

    // Reutilizar el mismo token responde 410
    const r2 = await rutaActivar.POST(
      new Request("http://localhost/api/public/activar-cuenta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password: "otra-clave-segura" })
      })
    );
    expect(r2.status).toBe(410);

    const cliente = await db();
    const luisId = crypto.randomUUID();
    await cliente.insert(schema.contacts).values({
      id: luisId,
      displayName: "Cumpleañero Test",
      firstName: "Luis",
      phone: "3355443322",
      phoneHash: huellaDeTelefono("3355443322"),
      birthDate: new Date(Date.UTC(2000, 4, 14)),
      birthYearKnown: false,
      municipality: "Tonalá",
      municipalityId: tonalaId,
      createdByUserId: x.u.MA,
      createdAt: new Date(),
      whatsappOptIn: true
    });
    await asegurarReglasPorOmision();
    await cliente
      .update(schema.whatsappAutomationRules)
      .set({ enabled: true })
      .where(eq(schema.whatsappAutomationRules.kind, "cumpleanos"));

    const fechaMayo14 = new Date("2026-05-14T16:00:00Z"); // 10:00 a.m. Jalisco
    const primera = await procesarReglasProgramadas(fechaMayo14);
    const segunda = await procesarReglasProgramadas(fechaMayo14);
    expect(primera.encolados).toBeGreaterThanOrEqual(1);
    expect(segunda.encolados).toBe(0);

    // El texto exacto que le llega: su nombre de pila de la ficha («Luis»), no el de la cuenta ni la
    // primera palabra del nombre completo («Cumpleañero»). El texto se descifra solo al leerlo.
    const textos = await cliente
      .select({ texto: schema.whatsappOutboundQueue.messageTextEncrypted })
      .from(schema.whatsappOutboundQueue)
      .where(eq(schema.whatsappOutboundQueue.contactId, luisId));
    expect(textos.map((f) => f.texto)).toEqual([
      "¡Feliz cumpleaños, Luis! 🎉 Desde Jalisco OS te mandamos un fuerte abrazo y nuestros mejores deseos en tu día. (Responde BAJA si prefieres no recibir estos mensajes.)"
    ]);
  });

  // ---------------------------------------------------------------------------------------------
  // Arreglos de la revisión del 2026-12-21: quién puede qué por el bot y qué se guarda en claro.
  // ---------------------------------------------------------------------------------------------

  /** Liga el WhatsApp de una persona de la estructura sin pasar por VINCULAR. */
  async function ligarWhatsapp(p: Persona, tel: string) {
    const cliente = await db();
    await cliente
      .update(schema.userProfiles)
      .set({ whatsappVerifiedPhoneHash: huellaDeTelefono(tel), whatsappVerifiedAt: new Date() })
      .where(eq(schema.userProfiles.id, x.u[p]));
  }
  const bot = async (tel: string, text: string, extra: { latitude?: number; longitude?: number } = {}) =>
    (await import("@/lib/whatsapp-bot-servicio")).procesarMensajeEntranteWhatsapp({ fromPhone: tel, text, modoSimulacion: true, ...extra });

  it("la conexión del QR y el simulador son solo del maestro; el simulador no se hace pasar por nadie", async () => {
    const rutaCuenta = await import("../app/api/whatsapp/cuenta/route");
    const rutaSimular = await import("../app/api/whatsapp/simular/route");
    const simular = (telefono: string) =>
      rutaSimular.POST(new Request("http://localhost/api/whatsapp/simular", { method: "POST", body: JSON.stringify({ telefono, texto: "hola" }) }));
    const ordenar = () =>
      rutaCuenta.POST(new Request("http://localhost/api/whatsapp/cuenta", { method: "POST", body: JSON.stringify({ command: "disconnect" }) }));

    // La administración municipal no ve ni toca la línea de todo el estado, ni usa el simulador.
    for (const p of ["AT", "AZ"] as const) {
      como(p);
      expect((await rutaCuenta.GET()).status).toBe(403);
      expect((await ordenar()).status).toBe(403);
      expect((await simular("3355500099")).status).toBe(403);
    }

    como("MA");
    const rCuentaMaestro = await rutaCuenta.GET();
    expect(rCuentaMaestro.status).toBe(200);
    // «Pasos para encender WhatsApp» cuenta cuántas personas del equipo ya ligaron su WhatsApp.
    const resumen = (await rCuentaMaestro.json()) as { equipoTotal: number; equipoVinculado: number };
    expect(resumen.equipoTotal).toBeGreaterThan(0);
    expect(resumen.equipoVinculado).toBeGreaterThanOrEqual(0);
    expect(resumen.equipoVinculado).toBeLessThanOrEqual(resumen.equipoTotal);
    // Un ciudadano del padrón o la cuenta de otra persona: rechazado, sin escribir nada a su nombre.
    expect((await simular("3311002200")).status).toBe(400);
    await ligarWhatsapp("L2", "3355500010");
    expect((await simular("3355500010")).status).toBe(400);
    // Un número que no es de nadie sí sirve, y el uso queda en la auditoría a nombre del maestro.
    const rLibre = await simular("3355500099");
    expect(rLibre.status).toBe(200);
    const { conversationId } = (await rLibre.json()) as { conversationId: string };
    const cliente = await db();
    const [auditoria] = await cliente
      .select({ actorUserId: schema.auditLogs.actorUserId })
      .from(schema.auditLogs)
      .where(sql`${schema.auditLogs.action} = 'whatsapp.simulation' AND ${schema.auditLogs.entityId} = ${conversationId}`);
    expect(auditoria?.actorUserId).toBe(x.u.MA);
  });

  it("VINCULAR: 5 intentos por hora por número y un solo código vivo por persona", async () => {
    const rutaVincular = await import("../app/api/whatsapp/vincular/route");
    for (let i = 0; i < 5; i++) {
      expect((await bot("3355500020", `VINCULAR ${100000 + i}`)).respuesta).toContain("venció o no existe");
    }
    expect((await bot("3355500020", "VINCULAR 100009")).respuesta).toContain("Demasiados intentos");

    como("K1");
    const { codigo: viejo } = (await (await rutaVincular.POST()).json()) as { codigo: string };
    const { codigo: nuevo } = (await (await rutaVincular.POST()).json()) as { codigo: string };
    expect((await bot("3355500021", `VINCULAR ${viejo}`)).respuesta).toContain("venció o no existe");
    expect((await bot("3355500021", `VINCULAR ${nuevo}`)).respuesta).toContain("vinculado");
  });

  it("el brigadista no registra apoyos por el bot y su prospecto no guarda teléfono ni calle", async () => {
    await ligarWhatsapp("M1", "3355500030");
    const cliente = await db();

    expect((await bot("3355500030", "Alta Laura Pérez Gómez, tel 3377001122, calle Morelos 45, col. Centro, Tonalá")).intencion).toBe("crear_ciudadano");
    expect((await bot("3355500030", "SI")).respuesta).toContain("prospecto");
    const { rows: prospectos } = await cliente.execute<{ fila: string }>(sql`
      SELECT row_to_json(p)::text AS fila FROM rapid_activity_prospects p WHERE created_by_user_id = ${x.u.M1}
    `);
    expect(prospectos.length).toBe(1);
    expect(prospectos[0]!.fila).not.toMatch(/3377|Morelos/);

    expect((await bot("3355500030", "apoyo tinaco para 3311002200")).intencion).toBe("registrar_utilidad");
    expect((await bot("3355500030", "SI")).respuesta).toContain("Solo consulta");
    const { rows: apoyos } = await cliente.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM contact_utilities WHERE contact_id = ${contactoTonalaId}
    `);
    expect(apoyos[0]?.n).toBe(0);
  });

  it("aprobar por el bot: el que invitó no decide; el líder del equipo y la administración del municipio sí", async () => {
    const cliente = await db();
    const pendiente = async (nombre: string) => {
      const id = crypto.randomUUID();
      await cliente.insert(schema.userProfiles).values({
        id,
        email: `zz-pend-${id.slice(0, 6)}@prueba.local`,
        displayName: nombre,
        roleId: (await cliente.select({ id: schema.roles.id }).from(schema.roles).where(eq(schema.roles.key, "visit_responsible")))[0]!.id,
        status: "pending",
        municipality: "Tonalá",
        invitedByUserId: x.u.M2
      });
      await cliente.insert(schema.teamMembers).values({ teamId: x.t.B1, userId: id });
      return id;
    };
    const p1 = await pendiente("zz Pendiente Uno");
    const p2 = await pendiente("zz Pendiente Dos");
    await ligarWhatsapp("M2", "3355500040");
    await ligarWhatsapp("L1", "3355500041");
    await ligarWhatsapp("AT", "3355500042");
    await ligarWhatsapp("AZ", "3355500043");

    // M2 compartió su QR, pero no manda sobre nadie; la administración de Zapopan no ve Tonalá.
    expect((await bot("3355500040", `APROBAR ${p1.slice(0, 8)}`)).respuesta).toContain("No encontré");
    expect((await bot("3355500043", `APROBAR ${p1.slice(0, 8)}`)).respuesta).toContain("No encontré");
    // El líder del equipo y la administración de su municipio sí.
    expect((await bot("3355500041", `APROBAR ${p1.slice(0, 8)}`)).respuesta).toContain("Aprobaste");
    expect((await bot("3355500042", `APROBAR ${p2.slice(0, 8)}`)).respuesta).toContain("Aprobaste");
  });

  it("peticiones e incidencias por el bot: sin datos de contacto en claro, municipio de su lugar y ubicación real", async () => {
    await ligarWhatsapp("L1", "3355500041");
    const cliente = await db();

    // Petición que menciona otro municipio y trae teléfono y calle del vecino.
    expect((await bot("3355500041", "peticion vecino de calle Hidalgo 99 col. Centro Zapopan pide poda, su tel 33 1234 5678")).intencion).toBe("registrar_peticion");
    await bot("3355500041", "SI");
    const { rows: peticiones } = await cliente.execute<{ fila: string; municipality_id: string | null }>(sql`
      SELECT row_to_json(s)::text AS fila, s.municipality_id FROM social_listening s WHERE created_by_user_id = ${x.u.L1}
    `);
    expect(peticiones.length).toBe(1);
    expect(peticiones[0]!.fila).not.toMatch(/1234|5678|Hidalgo 99/);
    // La llave es la de quien la anota (Tonalá), no la del municipio que menciona el texto.
    expect(peticiones[0]!.municipality_id).toBe(tonalaId);

    // Incidencia sin ubicación: no cae en un punto inventado; la pide y espera.
    const rInc = await bot("3355500041", "incidencia bache enorme frente a la escuela");
    expect(rInc.respuesta).toContain("ubicación");
    expect((await bot("3355500041", "SI")).respuesta).toContain("ubicación");
    const { rows: sinUbicacion } = await cliente.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM event_reports WHERE created_by_user_id = ${x.u.L1}
    `);
    expect(sinUbicacion[0]?.n).toBe(0);
    expect((await bot("3355500041", "", { latitude: 20.65, longitude: -103.3 })).respuesta).toContain("Confirma la incidencia");
    await bot("3355500041", "SI");
    const { rows: conUbicacion } = await cliente.execute<{ latitude: number; longitude: number }>(sql`
      SELECT latitude, longitude FROM event_reports WHERE created_by_user_id = ${x.u.L1}
    `);
    expect(conUbicacion.length).toBe(1);
    expect(Number(conUbicacion[0]!.latitude)).toBeCloseTo(20.65);
    expect(Number(conUbicacion[0]!.longitude)).toBeCloseTo(-103.3);
  });

  it("baja: «no más mensajes» da de baja y cancela lo que ya estaba en la cola; «cancelar» con borrador abierto no", async () => {
    const cliente = await db();
    const { encolarMensajeWhatsapp } = await import("@/lib/whatsapp-servicio");
    const vecino = async (tel: string) => {
      const id = crypto.randomUUID();
      await cliente.insert(schema.contacts).values({
        id,
        displayName: `zz Vecino ${tel.slice(-4)}`,
        phone: tel,
        phoneHash: huellaDeTelefono(tel),
        municipality: "Tonalá",
        municipalityId: tonalaId,
        createdByUserId: x.u.L1,
        actualContactUserId: x.u.L1,
        createdAt: new Date(),
        whatsappOptIn: true
      });
      return id;
    };

    const v1 = await vecino("3355500050");
    const pendiente = await encolarMensajeWhatsapp({
      telefono: "3355500050",
      mensaje: "Campaña que salía al rato",
      idempotencyKey: `prueba-baja-${crypto.randomUUID()}`,
      priority: 5,
      contactId: v1
    });
    expect(pendiente.encolado).toBe(true);
    expect((await bot("3355500050", "No más mensajes")).intencion).toBe("baja");
    const [ficha] = await cliente.select({ baja: schema.contacts.whatsappOptOutAt }).from(schema.contacts).where(eq(schema.contacts.id, v1));
    expect(ficha?.baja).not.toBeNull();
    const [fila] = await cliente
      .select({ status: schema.whatsappOutboundQueue.status })
      .from(schema.whatsappOutboundQueue)
      .where(eq(schema.whatsappOutboundQueue.id, pendiente.queueId!));
    expect(fila?.status).toBe("cancelled");

    // «Cancelar» mientras hay un registro a medias cancela el registro, no da de baja.
    const v2 = await vecino("3355500051");
    await bot("3355500051", "1");
    expect((await bot("3355500051", "Cancelar")).respuesta).toContain("Cancelado");
    const [ficha2] = await cliente.select({ baja: schema.contacts.whatsappOptOutAt }).from(schema.contacts).where(eq(schema.contacts.id, v2));
    expect(ficha2?.baja).toBeNull();
    // Sin nada abierto, «cancelar» sí es baja.
    expect((await bot("3355500051", "cancelar")).intencion).toBe("baja");
  });

  it("al vecino desconocido no se le promete seguimiento falso; una emergencia lleva al 911 y avisa a quien atiende", async () => {
    const rInc = await bot("3355500060", "hay un bache enorme en mi calle");
    expect(rInc.respuesta).not.toMatch(/coordinador .* ya lo tiene|ya turnamos/i);
    const rEme = await bot("3355500061", "emergencia hay un incendio en la esquina");
    expect(rEme.respuesta).toContain("911");

    // El aviso va al maestro y a la administración del municipio, no a la de otro municipio.
    const cliente = await db();
    for (const [p, tel] of [["AT", "3355500042"], ["AZ", "3355500043"]] as const) {
      await cliente
        .update(schema.userProfiles)
        .set({ phone: tel, whatsappVerifiedPhoneHash: huellaDeTelefono(tel), whatsappVerifiedAt: new Date() })
        .where(eq(schema.userProfiles.id, x.u[p]));
    }
    const { encolarAvisoMensajeCiudadano } = await import("@/lib/whatsapp-servicio");
    const avisados = await encolarAvisoMensajeCiudadano({ conversationId: rEme.conversationId, municipalityId: tonalaId, emergencia: true });
    expect(avisados).toBeGreaterThanOrEqual(1);
    const destinos = await cliente
      .select({ userProfileId: schema.whatsappOutboundQueue.userProfileId, priority: schema.whatsappOutboundQueue.priority })
      .from(schema.whatsappOutboundQueue)
      .where(sql`${schema.whatsappOutboundQueue.idempotencyKey} LIKE ${`aviso-ciudadano:${rEme.conversationId}:%`}`);
    expect(destinos.map((d) => d.userProfileId)).toContain(x.u.AT);
    expect(destinos.map((d) => d.userProfileId)).not.toContain(x.u.AZ);
    expect(destinos.every((d) => d.priority === 1)).toBe(true);
  });

  it("una campaña municipal aprobada por el maestro no sale de su municipio", async () => {
    const { crearCampanaWhatsapp, aprobarYEncolarCampana } = await import("@/lib/whatsapp-servicio");
    const { resolveUserNetworkScope } = await import("@/lib/network-hierarchy");
    const creada = await crearCampanaWhatsapp(x.actor("AT"), await resolveUserNetworkScope(x.u.AT), {
      name: "zz campaña de Tonalá",
      kind: "difusion",
      messageTemplate: "Hola {{nombre}}, te saluda el equipo.",
      segmentFilters: {}
    });
    expect(creada.ok).toBe(true);
    const campaignId = (creada as { campaignId: string }).campaignId;
    const aprobada = await aprobarYEncolarCampana(x.actor("MA"), await resolveUserNetworkScope(x.u.MA), campaignId);
    expect(aprobada.ok).toBe(true);

    const cliente = await db();
    const { rows } = await cliente.execute<{ municipality_id: string | null }>(sql`
      SELECT c.municipality_id FROM whatsapp_outbound_queue q JOIN contacts c ON c.id = q.contact_id
      WHERE q.campaign_id = ${campaignId}
    `);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.municipality_id === tonalaId)).toBe(true);

    // Y a cada quien con su nombre de pila de la ficha, sin llaves a la vista ni nada cifrado.
    const mensajes = await cliente
      .select({ texto: schema.whatsappOutboundQueue.messageTextEncrypted, pila: schema.contacts.firstName })
      .from(schema.whatsappOutboundQueue)
      .innerJoin(schema.contacts, eq(schema.contacts.id, schema.whatsappOutboundQueue.contactId))
      .where(eq(schema.whatsappOutboundQueue.campaignId, campaignId));
    expect(mensajes.length).toBe(rows.length);
    for (const m of mensajes) expect(m.texto).toBe(`Hola ${m.pila}, te saluda el equipo.`);
    expect(mensajes.map((m) => m.texto)).toContain("Hola Luis, te saluda el equipo.");
  });

  it("las restricciones CHECK de la migración 0032 rechazan valores fuera de catálogo", async () => {
    const cliente = await db();
    await expect(
      cliente.execute(sql`INSERT INTO whatsapp_accounts (label, provider) VALUES ('Mala', 'pirata')`)
    ).rejects.toThrow();
    await expect(
      cliente.execute(sql`
        INSERT INTO whatsapp_outbound_queue (priority, idempotency_key, recipient_phone_encrypted, recipient_phone_hash, message_text_encrypted)
        VALUES (9, 'bad-prio', '3312345678', 'hash', 'hola')
      `)
    ).rejects.toThrow();
  });
});
