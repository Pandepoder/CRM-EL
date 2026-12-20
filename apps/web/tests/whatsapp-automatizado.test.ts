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
    await cliente.insert(schema.contacts).values({
      id: crypto.randomUUID(),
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
