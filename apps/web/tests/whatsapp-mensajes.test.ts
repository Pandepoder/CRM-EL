import "dotenv/config";

import crypto from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuthenticatedActor, type ActorContext } from "@tonala/shared/auth";
import { huellaDeTelefono, schema } from "@tonala/shared/database";

import type * as AyudantesApi from "@/lib/api-helpers";
import { permissionsForRole } from "@/lib/permissions";
import type * as Recordatorios from "@/lib/recordatorios";

import { crearBaseDesechable } from "./base-desechable";
import { crearEstructuraDePrueba, type EstructuraDePrueba, type Persona } from "./estructura-de-prueba";

/**
 * Mensajes de WhatsApp que arma y cambia la administración (revisión del 2026-12-22,
 * docs/auditoria/2026-12-22-revision-mensajes-whatsapp.md):
 * - matriz de /api/whatsapp/reglas (GET, POST, PATCH) y /api/whatsapp/campanas (+ [id], incluida «editar»);
 * - validaciones: hora de 8 a 20, fecha que exista, marcadores bien escritos;
 * - el texto exacto que le llega a cada persona (nombre de su cuenta o de su ficha, sin rellenos);
 * - la regla editada es la que sale en la siguiente vuelta; la campaña pausada se corrige en la cola;
 * - la baja es del teléfono (todas sus fichas) y la ficha dada de baja no recibe lo que estaba en cola;
 * - las fechas conmemorativas avanzan por tandas y una agenda municipal no sale de su municipio;
 * - segunda revisión (P1-P5, T1-T7, U3): el envío manual respeta la baja del teléfono, aprobar y corregir a la
 *   vez no mezclan textos, pausar/cancelar por alcance y por estado, volver a aceptar queda en la auditoría,
 *   lo guardado con «{nombre}» no sale, el saludo con «Ma.», la alerta de Logística y el alta repetida.
 */

const sesion: { actor: ActorContext | null } = { actor: null };
vi.mock("@/lib/api-helpers", async (importarOriginal) => {
  const original = await importarOriginal<typeof AyudantesApi>();
  return { ...original, actorFromSession: async () => sesion.actor };
});
// La agenda de la mañana solo sale si la persona tiene pendientes: aquí siempre tiene uno vencido y uno próximo.
vi.mock("@/lib/recordatorios", async (importarOriginal) => {
  const original = await importarOriginal<typeof Recordatorios>();
  return {
    ...original,
    recordatoriosDe: async () => ({ vencidas: [], totalVencidas: 1, proximas: [], totalProximas: 1, horasDeAviso: 24 })
  };
});

let base: Awaited<ReturnType<typeof crearBaseDesechable>>;
let x: EstructuraDePrueba;
const db = async () => (await import("@/lib/db-client")).getDatabaseClient();

/** Una cuenta de administración que todavía no tiene municipio (la 0022 la dejó en «General»). */
let adminSinMunicipioId = "";
const actorSinMunicipio = () =>
  createAuthenticatedActor({
    actorId: adminSinMunicipioId,
    roles: ["admin"],
    permissions: permissionsForRole("admin"),
    correlationId: crypto.randomUUID(),
    authenticationMethod: "password",
    requestStartedAt: new Date()
  });

function como(p: Persona | "AS" | null) {
  sesion.actor = p === null ? null : p === "AS" ? actorSinMunicipio() : x.actor(p);
}

const peticion = (metodo: string, cuerpo?: unknown) =>
  new Request("http://localhost/api/whatsapp", {
    method: metodo,
    headers: { "Content-Type": "application/json" },
    ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) })
  });

let tonalaId = "";
let zapopanId = "";
let generalId = "";

async function ciudadano(datos: {
  tel: string;
  nombre: string;
  pila?: string | null;
  municipio: "Tonalá" | "Zapopan" | "General";
  colonia?: string;
  militancia?: string;
  nacimiento?: Date;
  id?: string;
  huellaDe?: string;
}) {
  const cliente = await db();
  const id = datos.id ?? crypto.randomUUID();
  const municipalityId = datos.municipio === "Tonalá" ? tonalaId : datos.municipio === "Zapopan" ? zapopanId : generalId;
  await cliente.insert(schema.contacts).values({
    id,
    displayName: datos.nombre,
    firstName: datos.pila === undefined ? datos.nombre.split(" ")[0]! : datos.pila,
    phone: datos.tel,
    phoneHash: huellaDeTelefono(datos.huellaDe ?? datos.tel),
    colony: datos.colonia ?? null,
    municipality: datos.municipio === "General" ? null : datos.municipio,
    municipalityId,
    panMilitancy: datos.militancia ?? "no_registrada",
    birthDate: datos.nacimiento ?? null,
    birthYearKnown: Boolean(datos.nacimiento),
    createdByUserId: x.u.MA,
    actualContactUserId: x.u.MA,
    createdAt: new Date(),
    whatsappOptIn: true
  });
  return id;
}

/** Lo que hay en la cola para una ficha (o una cuenta), con el texto ya descifrado. */
async function enCola(filtro: { contactId?: string; ruleId?: string; campaignId?: string; userProfileId?: string }) {
  const q = schema.whatsappOutboundQueue;
  const cliente = await db();
  return cliente
    .select({
      id: q.id,
      texto: q.messageTextEncrypted,
      status: q.status,
      lastError: q.lastError,
      contactId: q.contactId,
      userProfileId: q.userProfileId
    })
    .from(q)
    .where(
      and(
        filtro.contactId ? eq(q.contactId, filtro.contactId) : undefined,
        filtro.ruleId ? eq(q.ruleId, filtro.ruleId) : undefined,
        filtro.campaignId ? eq(q.campaignId, filtro.campaignId) : undefined,
        filtro.userProfileId ? eq(q.userProfileId, filtro.userProfileId) : undefined
      )
    );
}

const reglaPorOmision = async (kind: string) =>
  (await (await db()).select({ id: schema.whatsappAutomationRules.id }).from(schema.whatsappAutomationRules).where(
    and(eq(schema.whatsappAutomationRules.kind, kind), sql`${schema.whatsappAutomationRules.municipalityId} IS NULL`)
  ))[0]!.id;

describe("mensajes de WhatsApp: quién los cambia, cómo se arman y a quién le llegan", () => {
  beforeAll(async () => {
    base = await crearBaseDesechable("wamensajes");
    x = await crearEstructuraDePrueba(await db());
    const cliente = await db();
    const munis = await cliente
      .select({ id: schema.municipalities.id, name: schema.municipalities.name, kind: schema.municipalities.kind })
      .from(schema.municipalities);
    tonalaId = munis.find((m) => m.name === "Tonalá")!.id;
    zapopanId = munis.find((m) => m.name === "Zapopan")!.id;
    generalId = munis.find((m) => m.kind === "general")!.id;

    // Uno que la 0022 dejó en General: la regla de la 0023 ya no deja crearlo así, se imita el legado
    // (igual que en administracion-municipal.test.ts).
    adminSinMunicipioId = crypto.randomUUID();
    const [rolAdmin] = await cliente.select({ id: schema.roles.id }).from(schema.roles).where(eq(schema.roles.key, "admin"));
    await cliente.execute(sql`ALTER TABLE user_profiles DISABLE TRIGGER user_profiles_regla_de_administracion`);
    await cliente.insert(schema.userProfiles).values({
      id: adminSinMunicipioId,
      email: `zz-as-${adminSinMunicipioId.slice(0, 6)}@prueba.local`,
      displayName: "zz Admin sin municipio",
      roleId: rolAdmin!.id,
      status: "active"
    });
    await cliente.execute(sql`ALTER TABLE user_profiles ENABLE TRIGGER user_profiles_regla_de_administracion`);
  }, 120_000);

  afterAll(async () => {
    await base?.borrar();
  });

  // ---------------------------------------------------------------------------------------------
  // Reglas automáticas: matriz y validaciones
  // ---------------------------------------------------------------------------------------------

  it("reglas: 401 sin sesión y 403 a dirección, líder, capturista y brigadista", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    const reglaEstatal = { kind: "fecha_conmemorativa", name: "zz Día", messageTemplate: "¡Feliz día, {{nombre}}!", day: 3, month: 3, sendHour: 9 };

    como(null);
    expect((await ruta.GET()).status).toBe(401);
    expect((await ruta.POST(peticion("POST", reglaEstatal))).status).toBe(401);
    expect((await ruta.PATCH(peticion("PATCH", { id: crypto.randomUUID(), enabled: true }))).status).toBe(401);

    for (const p of ["D", "L1", "K1", "M1"] as const) {
      como(p);
      expect((await ruta.GET()).status, p).toBe(403);
      expect((await ruta.POST(peticion("POST", reglaEstatal))).status, p).toBe(403);
      expect((await ruta.PATCH(peticion("PATCH", { id: await reglaPorOmision("cumpleanos").catch(() => crypto.randomUUID()), enabled: true }))).status, p).toBe(403);
    }
  });

  it("reglas: la administración municipal crea felicitaciones en su municipio y no toca las estatales ni las de otro", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    const cliente = await db();

    // El maestro ve todo y lo puede cambiar todo; con eso también quedan las reglas de siempre.
    como("MA");
    const delMaestro = (await (await ruta.GET()).json()) as { items: Array<{ kind: string; puedeEditar: boolean; municipalityName: string | null }> };
    expect(delMaestro.items.length).toBeGreaterThanOrEqual(6);
    expect(delMaestro.items.every((r) => r.puedeEditar)).toBe(true);

    // Admin sin municipio: no crea (su regla saldría a todo Jalisco), no ve ni cambia nada.
    como("AS");
    const fecha = { kind: "fecha_conmemorativa", name: "zz Día del Maestro", messageTemplate: "¡Feliz día, {{nombre}}!", day: 15, month: 5, sendHour: 9 };
    expect((await ruta.POST(peticion("POST", fecha))).status).toBe(403);
    expect(((await (await ruta.GET()).json()) as { items: unknown[] }).items).toEqual([]);
    expect((await ruta.PATCH(peticion("PATCH", { id: await reglaPorOmision("cumpleanos"), enabled: true }))).status).toBe(404);

    // Admin de Tonalá: crea su fecha (queda de Tonalá), pero no avisos al equipo; incidencias_rezagadas no existe.
    como("AT");
    const rCrear = await ruta.POST(peticion("POST", { ...fecha, day: 3, month: 3 }));
    expect(rCrear.status).toBe(201);
    const { id: deTonala } = (await rCrear.json()) as { id: string };
    const [guardada] = await cliente
      .select({ municipalityId: schema.whatsappAutomationRules.municipalityId })
      .from(schema.whatsappAutomationRules)
      .where(eq(schema.whatsappAutomationRules.id, deTonala));
    expect(guardada?.municipalityId).toBe(tonalaId);
    for (const kind of ["agenda_diaria", "stock_bajo"]) {
      expect((await ruta.POST(peticion("POST", { kind, name: "zz aviso", messageTemplate: "Hola {{nombre}}: {{resumen}}", sendHour: 9 }))).status, kind).toBe(403);
    }
    const rRezagadas = await ruta.POST(peticion("POST", { kind: "incidencias_rezagadas", name: "zz rezagadas", messageTemplate: "Hola {{nombre}}", sendHour: 9 }));
    expect(rRezagadas.status).toBe(400);
    expect(((await rRezagadas.json()) as { message: string }).message).toBe("Ese aviso todavía no existe.");

    // Ve las estatales (para saber qué sale) sin poder cambiarlas; la suya sí.
    const deAT = (await (await ruta.GET()).json()) as { items: Array<{ id: string; puedeEditar: boolean; municipalityName: string | null }> };
    expect(deAT.items.find((r) => r.id === deTonala)).toMatchObject({ puedeEditar: true, municipalityName: "Tonalá" });
    expect(deAT.items.filter((r) => r.municipalityName === null).length).toBeGreaterThan(0);
    expect(deAT.items.filter((r) => r.municipalityName === null).every((r) => !r.puedeEditar)).toBe(true);

    // Una estatal o una de otro municipio no existen para ella: 404. Un id mal formado, también.
    como("AZ");
    const rZapopan = await ruta.POST(peticion("POST", { ...fecha, name: "zz Día de Zapopan", day: 4, month: 4 }));
    expect(rZapopan.status).toBe(201);
    const { id: deZapopan } = (await rZapopan.json()) as { id: string };
    como("AT");
    expect((await ruta.PATCH(peticion("PATCH", { id: await reglaPorOmision("cumpleanos"), enabled: true }))).status).toBe(404);
    expect((await ruta.PATCH(peticion("PATCH", { id: deZapopan, messageTemplate: "Hola {{nombre}}, de Tonalá" }))).status).toBe(404);
    expect((await ruta.PATCH(peticion("PATCH", { id: "no-es-uuid", enabled: false }))).status).toBe(404);
    expect(((await (await ruta.GET()).json()) as { items: Array<{ id: string }> }).items.map((r) => r.id)).not.toContain(deZapopan);

    // La suya sí: nombre, texto, hora y fecha; la auditoría dice qué cambió.
    const rEditar = await ruta.PATCH(
      peticion("PATCH", { id: deTonala, name: "zz Día del Maestro (Tonalá)", messageTemplate: "¡Felicidades, {{Nombre}}!", sendHour: 10, day: 5, month: 3 })
    );
    expect(rEditar.status).toBe(200);
    const [editada] = await cliente.select().from(schema.whatsappAutomationRules).where(eq(schema.whatsappAutomationRules.id, deTonala));
    expect(editada).toMatchObject({ name: "zz Día del Maestro (Tonalá)", messageTemplate: "¡Felicidades, {{Nombre}}!", sendHour: 10, day: 5, month: 3 });
    const [auditoria] = await cliente
      .select({ afterData: schema.auditLogs.afterData, beforeData: schema.auditLogs.beforeData })
      .from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.action, "whatsapp.rule_update"), eq(schema.auditLogs.entityId, deTonala)));
    expect((auditoria?.afterData as { campos: string[] }).campos.sort()).toEqual(["day", "messageTemplate", "name", "sendHour"]);
    expect(auditoria?.beforeData).toMatchObject({ sendHour: 9, day: 3 });

    // El maestro cambia la estatal y la de cualquier municipio, y crea avisos al equipo (estatales).
    como("MA");
    expect((await ruta.PATCH(peticion("PATCH", { id: deZapopan, enabled: false }))).status).toBe(200);
    const rAgenda = await ruta.POST(
      peticion("POST", { kind: "agenda_diaria", name: "zz agenda", messageTemplate: "Buenos días, {{nombre}}: {{resumen}}", sendHour: 8, enabled: false })
    );
    expect(rAgenda.status).toBe(201);
  });

  it("reglas: un aviso al equipo de su municipio que quedó de antes no lo edita ni lo activa la administración municipal", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    const cliente = await db();
    const r = schema.whatsappAutomationRules;
    // Creada por la API antes de que solo el maestro pudiera (hueco F2).
    const [vieja] = await cliente
      .insert(r)
      .values({ kind: "agenda_diaria", name: "zz agenda vieja de Tonalá", messageTemplate: "Hola {{nombre}}: {{resumen}}", sendHour: 8, enabled: false, municipalityId: tonalaId, createdByUserId: x.u.AT })
      .returning({ id: r.id });
    const id = vieja!.id;

    como("AT");
    const lista = (await (await ruta.GET()).json()) as { items: Array<{ id: string; puedeEditar: boolean }> };
    expect(lista.items.find((x) => x.id === id)).toMatchObject({ puedeEditar: false });
    expect((await ruta.PATCH(peticion("PATCH", { id, enabled: true }))).status).toBe(404);
    expect((await ruta.PATCH(peticion("PATCH", { id, messageTemplate: "Hola {{nombre}}, texto de Tonalá: {{resumen}}" }))).status).toBe(404);
    const [igual] = await cliente.select({ enabled: r.enabled, messageTemplate: r.messageTemplate }).from(r).where(eq(r.id, id));
    expect(igual).toEqual({ enabled: false, messageTemplate: "Hola {{nombre}}: {{resumen}}" });

    // El maestro sí.
    como("MA");
    expect((await ruta.PATCH(peticion("PATCH", { id, messageTemplate: "Buenos días, {{nombre}}: {{resumen}}" }))).status).toBe(200);
  });

  it("reglas: la misma fecha mandada dos veces (se perdió la respuesta) no queda repetida", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    como("AT");
    const fecha = { kind: "fecha_conmemorativa", name: "zz Repetida", messageTemplate: "¡Feliz día, {{nombre}}!", day: 7, month: 7, sendHour: 9 };
    const primera = await ruta.POST(peticion("POST", fecha));
    expect(primera.status).toBe(201);
    const segunda = await ruta.POST(peticion("POST", fecha));
    expect(segunda.status).toBe(200);
    expect(((await segunda.json()) as { id: string }).id).toBe(((await primera.json()) as { id: string }).id);
    // Otra persona con la misma fecha sí crea la suya (es de otro municipio).
    como("AZ");
    expect((await ruta.POST(peticion("POST", fecha))).status).toBe(201);
  });

  it("reglas: hora fuera de 8 a 20, fecha que no existe y marcador mal escrito responden 400 con qué corregir", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    como("AT");
    const base = { kind: "fecha_conmemorativa", name: "zz Nochebuena", messageTemplate: "¡Feliz Nochebuena, {{nombre}}!", day: 24, month: 12, sendHour: 10 };
    const mensaje = async (r: Response) => ((await r.json()) as { message: string }).message;

    const r21 = await ruta.POST(peticion("POST", { ...base, sendHour: 21 }));
    expect(r21.status).toBe(400);
    expect(await mensaje(r21)).toContain("de 8 a 20 h");
    const r31Abril = await ruta.POST(peticion("POST", { ...base, day: 31, month: 4 }));
    expect(r31Abril.status).toBe(400);
    expect(await mensaje(r31Abril)).toBe("El 31 de abril no existe. Revisa el día y el mes.");
    expect((await ruta.POST(peticion("POST", { ...base, day: 30, month: 2 }))).status).toBe(400);
    const rLlave = await ruta.POST(peticion("POST", { ...base, messageTemplate: "¡Feliz Nochebuena, {Nombre}!" }));
    expect(rLlave.status).toBe(400);
    expect(await mensaje(rLlave)).toContain("{Nombre}");
    const rColonia = await ruta.POST(peticion("POST", { ...base, messageTemplate: "¡Feliz Nochebuena, {{apellido}}!" }));
    expect(rColonia.status).toBe(400);
    expect(await mensaje(rColonia)).toContain("{{apellido}}");
    // El 29 de febrero sí vale (sale en años bisiestos).
    const rBisiesto = await ruta.POST(peticion("POST", { ...base, name: "zz Bisiesto", day: 29, month: 2 }));
    expect(rBisiesto.status).toBe(201);

    // Lo mismo al editar.
    const { id } = (await rBisiesto.json()) as { id: string };
    expect((await ruta.PATCH(peticion("PATCH", { id, sendHour: 21 }))).status).toBe(400);
    expect((await ruta.PATCH(peticion("PATCH", { id, sendHour: 7 }))).status).toBe(400);
    expect((await ruta.PATCH(peticion("PATCH", { id, day: 31, month: 4 }))).status).toBe(400);
    expect((await ruta.PATCH(peticion("PATCH", { id, month: 4, day: 31 }))).status).toBe(400);
    expect((await ruta.PATCH(peticion("PATCH", { id, messageTemplate: "Hola {{nombre completo}}" }))).status).toBe(400);

    // En la agenda (solo el maestro) no hay colonia.
    como("MA");
    const rAgenda = await ruta.POST(
      peticion("POST", { kind: "agenda_diaria", name: "zz agenda", messageTemplate: "Hola {{nombre}} de {{colonia}}", sendHour: 8 })
    );
    expect(rAgenda.status).toBe(400);
    expect(await mensaje(rAgenda)).toContain("{{colonia}}");
  });

  it("el maestro edita la felicitación de cumpleaños y la siguiente vuelta ya manda el texto nuevo, con el nombre de la ficha", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    const { procesarReglasProgramadas } = await import("@/lib/whatsapp-servicio");
    const ana = await ciudadano({ tel: "3371000001", nombre: "Ana Cumpleañera Ruiz", pila: "Ana", municipio: "Tonalá", nacimiento: new Date(Date.UTC(1985, 6, 20)) });

    const idCumple = await reglaPorOmision("cumpleanos");
    como("MA");
    const r = await ruta.PATCH(peticion("PATCH", { id: idCumple, enabled: true, messageTemplate: "¡Feliz cumpleaños, {{nombre}}! Te saluda tu diputada." }));
    expect(r.status).toBe(200);
    expect(((await r.json()) as { campos: string[] }).campos.sort()).toEqual(["enabled", "messageTemplate"]);

    await procesarReglasProgramadas(new Date("2026-07-20T16:00:00Z")); // 10:00 en Jalisco
    const filas = await enCola({ contactId: ana, ruleId: idCumple });
    expect(filas.map((f) => f.texto)).toEqual(["¡Feliz cumpleaños, Ana! Te saluda tu diputada."]);
    // Una segunda vuelta el mismo día no repite.
    await procesarReglasProgramadas(new Date("2026-07-20T17:00:00Z"));
    expect((await enCola({ contactId: ana, ruleId: idCumple })).length).toBe(1);
  });

  // ---------------------------------------------------------------------------------------------
  // Campañas: matriz, vista previa y corrección
  // ---------------------------------------------------------------------------------------------

  it("campañas: 401 sin sesión, 403 a quien no es administración, 403 al admin sin municipio y 404 fuera de alcance", async () => {
    const ruta = await import("../app/api/whatsapp/campanas/route");
    const rutaId = await import("../app/api/whatsapp/campanas/[id]/route");
    const nueva = { name: "zz campaña", messageTemplate: "Hola {{nombre}}, te saluda el equipo.", segmentFilters: { militancia: "zz_matriz" } };
    const patch = (id: string, cuerpo: unknown) => rutaId.PATCH(peticion("PATCH", cuerpo), { params: Promise.resolve({ id }) });

    como(null);
    expect((await ruta.GET()).status).toBe(401);
    expect((await ruta.POST(peticion("POST", nueva))).status).toBe(401);
    expect((await patch(crypto.randomUUID(), { accion: "aprobar" })).status).toBe(401);

    for (const p of ["D", "L1", "K1", "M1"] as const) {
      como(p);
      expect((await ruta.GET()).status, p).toBe(403);
      expect((await ruta.POST(peticion("POST", nueva))).status, p).toBe(403);
      expect((await ruta.POST(peticion("POST", { previewOnly: true }))).status, p).toBe(403);
      expect((await patch(crypto.randomUUID(), { accion: "editar", name: "zz" })).status, p).toBe(403);
    }

    como("AS");
    expect((await ruta.POST(peticion("POST", nueva))).status).toBe(403);

    // Admin de Tonalá: crea sin decir el tipo; un marcador mal escrito no pasa.
    await ciudadano({ tel: "3372000001", nombre: "Marta Matriz", municipio: "Tonalá", militancia: "zz_matriz" });
    como("AT");
    const rCrear = await ruta.POST(peticion("POST", nueva));
    expect(rCrear.status).toBe(201);
    const { campaignId } = (await rCrear.json()) as { campaignId: string };
    const rMala = await ruta.POST(peticion("POST", { ...nueva, messageTemplate: "Hola {Nombre}, te saluda el equipo." }));
    expect(rMala.status).toBe(400);
    expect(((await rMala.json()) as { message: string }).message).toContain("{Nombre}");
    expect((await patch(campaignId, { accion: "editar", messageTemplate: "Hola {{apellido}}" })).status).toBe(400);
    expect((await patch(campaignId, { accion: "editar", name: "zz campaña corregida" })).status).toBe(200);

    // La vista previa dice a cuántos de verdad, el tope y el ritmo de la línea.
    const prev = (await (await ruta.POST(peticion("POST", { previewOnly: true, segmentFilters: { militancia: "zz_matriz" } }))).json()) as {
      totalElegibles: number;
      totalSinTope: number;
      tope: number;
      limiteDiario: number;
    };
    expect(prev).toMatchObject({ totalElegibles: 1, totalSinTope: 1, tope: 5000 });
    expect(prev.limiteDiario).toBeGreaterThanOrEqual(10);

    // Zapopan no ve ni corrige la de Tonalá; un id mal formado, tampoco existe.
    como("AZ");
    expect((await patch(campaignId, { accion: "editar", name: "zz de Zapopan" })).status).toBe(404);
    expect((await patch(campaignId, { accion: "aprobar" })).status).toBe(404);
    expect((await patch("no-es-uuid", { accion: "editar", name: "zz" })).status).toBe(404);
    // Ni la pausa ni la cancela (antes nadie lo vigilaba).
    for (const accion of ["pausar", "cancelar"]) expect((await patch(campaignId, { accion })).status, `AZ ${accion}`).toBe(404);

    // Admin sin municipio: no ve campañas, no le cuenta a nadie y no toca la de Tonalá.
    como("AS");
    expect(((await (await ruta.GET()).json()) as { items: unknown[] }).items).toEqual([]);
    const prevAS = (await (await ruta.POST(peticion("POST", { previewOnly: true, segmentFilters: { militancia: "zz_matriz" } }))).json()) as {
      totalElegibles: number;
    };
    expect(prevAS.totalElegibles).toBe(0);
    for (const cuerpo of [{ accion: "editar", name: "zz" }, { accion: "aprobar" }, { accion: "pausar" }, { accion: "cancelar" }]) {
      expect((await patch(campaignId, cuerpo)).status, `AS ${cuerpo.accion}`).toBe(404);
    }
    const estadoDe = async (id: string) =>
      (await (await db()).select({ status: schema.whatsappCampaigns.status }).from(schema.whatsappCampaigns).where(eq(schema.whatsappCampaigns.id, id)))[0]?.status;
    expect(await estadoDe(campaignId)).toBe("borrador");

    // Una campaña estatal del maestro no existe para la administración municipal.
    como("MA");
    const rEstatal = await ruta.POST(peticion("POST", { ...nueva, name: "zz estatal", segmentFilters: { militancia: "zz_estatal" } }));
    expect(rEstatal.status).toBe(201);
    const { campaignId: estatal } = (await rEstatal.json()) as { campaignId: string };
    como("AT");
    for (const cuerpo of [{ accion: "editar", name: "zz" }, { accion: "aprobar" }, { accion: "pausar" }, { accion: "cancelar" }]) {
      expect((await patch(estatal, cuerpo)).status, `AT ${cuerpo.accion} estatal`).toBe(404);
    }
    // Pausar solo lo que se está enviando; lo cancelado ya no se pausa ni se reanuda.
    como("MA");
    const rPausarBorrador = await patch(estatal, { accion: "pausar" });
    expect(rPausarBorrador.status).toBe(409);
    expect(((await rPausarBorrador.json()) as { code: string }).code).toBe("estado");
    expect((await patch(estatal, { accion: "cancelar" })).status).toBe(200);
    expect((await patch(estatal, { accion: "pausar" })).status).toBe(409);
    expect((await patch(estatal, { accion: "cancelar" })).status).toBe(409);
    expect((await patch(estatal, { accion: "aprobar" })).status).toBe(409);
    expect(await estadoDe(estatal)).toBe("cancelada");

    // El maestro corrige cualquiera. Ya aprobada, nadie la corrige: 409.
    como("MA");
    expect((await patch(campaignId, { accion: "editar", messageTemplate: "Hola {{Nombre}}, te saluda el equipo de Tonalá." })).status).toBe(200);
    como("AT");
    expect((await patch(campaignId, { accion: "aprobar" })).status).toBe(200);
    const rTarde = await patch(campaignId, { accion: "editar", name: "zz tarde" });
    expect(rTarde.status).toBe(409);
    expect(((await rTarde.json()) as { code: string }).code).toBe("estado");

    // Y lo que salió lleva el texto corregido, con su nombre.
    expect((await enCola({ campaignId })).map((f) => f.texto)).toEqual(["Hola Marta, te saluda el equipo de Tonalá."]);
    const cliente = await db();
    const auditoria = await cliente
      .select({ actorUserId: schema.auditLogs.actorUserId })
      .from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.action, "whatsapp.campaign_update"), eq(schema.auditLogs.entityId, campaignId)));
    expect(auditoria.map((a) => a.actorUserId).sort()).toEqual([x.u.AT, x.u.MA].sort());
  });

  it("una campaña pausada se corrige en la cola; al reanudar sale el texto nuevo y lo que canceló una BAJA no vuelve", async () => {
    const ruta = await import("../app/api/whatsapp/campanas/route");
    const rutaId = await import("../app/api/whatsapp/campanas/[id]/route");
    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");
    const patch = (id: string, cuerpo: unknown) => rutaId.PATCH(peticion("PATCH", cuerpo), { params: Promise.resolve({ id }) });

    const pedro = await ciudadano({ tel: "3373000001", nombre: "Pedro Pausa", municipio: "Tonalá", militancia: "zz_pausa" });
    const paula = await ciudadano({ tel: "3373000002", nombre: "Paula Pausa", municipio: "Tonalá", militancia: "zz_pausa" });
    const pilar = await ciudadano({ tel: "3373000003", nombre: "Pilar Pausa", municipio: "Tonalá", militancia: "zz_pausa" });

    como("AT");
    const rCrear = await ruta.POST(
      peticion("POST", { name: "zz pausa", messageTemplate: "Hola {{nombre}}, texto viejo.", segmentFilters: { militancia: "zz_pausa" } })
    );
    const { campaignId } = (await rCrear.json()) as { campaignId: string };
    expect(((await (await patch(campaignId, { accion: "aprobar" })).json()) as { encolados: number }).encolados).toBe(3);

    // Pilar responde BAJA mientras sale; luego se pausa y se corrige el texto.
    await procesarMensajeEntranteWhatsapp({ fromPhone: "3373000003", text: "BAJA", modoSimulacion: true });
    expect((await patch(campaignId, { accion: "pausar" })).status).toBe(200);
    const rEditar = await patch(campaignId, { accion: "editar", messageTemplate: "Hola {{nombre}}, texto nuevo." });
    expect(rEditar.status).toBe(200);
    expect(((await rEditar.json()) as { reescritas: number }).reescritas).toBe(2);

    const textos = async () => Object.fromEntries((await enCola({ campaignId })).map((f) => [f.contactId, { texto: f.texto, status: f.status }]));
    expect(await textos()).toEqual({
      [pedro]: { texto: "Hola Pedro, texto nuevo.", status: "cancelled" },
      [paula]: { texto: "Hola Paula, texto nuevo.", status: "cancelled" },
      [pilar]: { texto: "Hola Pilar, texto viejo.", status: "cancelled" }
    });

    // Paula sale del padrón mientras está pausada.
    const { darDeBajaCiudadano } = await import("@/lib/baja-ciudadano");
    expect(await darDeBajaCiudadano(paula, x.actor("AT"))).toBe(true);

    // Reanudar: vuelve lo de la pausa, con el texto nuevo; lo de la BAJA y la ficha dada de baja se quedan cancelados.
    expect((await patch(campaignId, { accion: "aprobar" })).status).toBe(200);
    expect(await textos()).toEqual({
      [pedro]: { texto: "Hola Pedro, texto nuevo.", status: "pending" },
      [paula]: { texto: "Hola Paula, texto nuevo.", status: "cancelled" },
      [pilar]: { texto: "Hola Pilar, texto viejo.", status: "cancelled" }
    });
  });

  it("aprobar y corregir a la vez: lo que queda por salir lleva el mismo texto que enseña la campaña", async () => {
    const { crearCampanaWhatsapp, aprobarYEncolarCampana, editarCampanaWhatsapp, pausarOCancelarCampana } = await import("@/lib/whatsapp-servicio");
    const { resolveUserNetworkScope } = await import("@/lib/network-hierarchy");
    const alcanceAT = await resolveUserNetworkScope(x.u.AT);
    const alcanceMA = await resolveUserNetworkScope(x.u.MA);
    for (let i = 1; i <= 6; i++) await ciudadano({ tel: `33730100${String(i).padStart(2, "0")}`, nombre: `Carrera ${i}`, municipio: "Tonalá", militancia: "zz_carrera" });

    const revisar = async (campaignId: string, respuestas: Array<{ ok: boolean; status?: number }>) => {
      // Las dos no pueden fallar; y si una falla es con 409, no con otra cosa.
      expect(respuestas.some((r) => r.ok)).toBe(true);
      for (const r of respuestas) if (!r.ok) expect(r.status).toBe(409);
      const [camp] = await (await db())
        .select({ messageTemplate: schema.whatsappCampaigns.messageTemplate, status: schema.whatsappCampaigns.status })
        .from(schema.whatsappCampaigns)
        .where(eq(schema.whatsappCampaigns.id, campaignId));
      const palabra = camp!.messageTemplate.includes("NUEVO") ? "NUEVO" : "viejo";
      const pendientes = (await enCola({ campaignId })).filter((f) => f.status === "pending");
      expect(pendientes.every((f) => f.texto.includes(palabra)), `${palabra}: ${pendientes.map((f) => f.texto).join(" | ")}`).toBe(true);
    };

    // En borrador.
    const borrador = await crearCampanaWhatsapp(x.actor("AT"), alcanceAT, {
      name: "zz carrera borrador",
      messageTemplate: "Hola {{nombre}}, texto viejo.",
      segmentFilters: { militancia: "zz_carrera" }
    });
    const idBorrador = (borrador as { campaignId: string }).campaignId;
    await revisar(
      idBorrador,
      await Promise.all([
        aprobarYEncolarCampana(x.actor("MA"), alcanceMA, idBorrador),
        editarCampanaWhatsapp(x.actor("AT"), alcanceAT, idBorrador, { messageTemplate: "Hola {{nombre}}, texto NUEVO." })
      ])
    );

    // Pausada (la reanudación revive filas mientras alguien corrige).
    const pausada = await crearCampanaWhatsapp(x.actor("AT"), alcanceAT, {
      name: "zz carrera pausada",
      messageTemplate: "Hola {{nombre}}, texto viejo.",
      segmentFilters: { militancia: "zz_carrera" }
    });
    const idPausada = (pausada as { campaignId: string }).campaignId;
    expect((await aprobarYEncolarCampana(x.actor("AT"), alcanceAT, idPausada)).ok).toBe(true);
    expect((await pausarOCancelarCampana(x.actor("AT"), alcanceAT, idPausada, "pausada")).ok).toBe(true);
    await revisar(
      idPausada,
      await Promise.all([
        aprobarYEncolarCampana(x.actor("MA"), alcanceMA, idPausada),
        editarCampanaWhatsapp(x.actor("AT"), alcanceAT, idPausada, { messageTemplate: "Hola {{nombre}}, texto NUEVO." })
      ])
    );
  });

  it("lo guardado antes con «{nombre}» no sale: aprobar responde 400 y el motor salta la regla", async () => {
    const rutaId = await import("../app/api/whatsapp/campanas/[id]/route");
    const { procesarReglasProgramadas } = await import("@/lib/whatsapp-servicio");
    const cliente = await db();
    await ciudadano({ tel: "3373020001", nombre: "Lola Llave", municipio: "Tonalá", militancia: "zz_llave" });
    const [vieja] = await cliente
      .insert(schema.whatsappCampaigns)
      .values({
        name: "zz campaña vieja",
        municipalityId: tonalaId,
        messageTemplate: "Hola {nombre}, te saluda el equipo.",
        segmentFilters: { militancia: "zz_llave" },
        createdByUserId: x.u.AT
      })
      .returning({ id: schema.whatsappCampaigns.id });
    como("AT");
    const r = await rutaId.PATCH(peticion("PATCH", { accion: "aprobar" }), { params: Promise.resolve({ id: vieja!.id }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { code: string; message: string })).toMatchObject({ code: "marcador_invalido", message: expect.stringContaining("{nombre}") });
    expect(await enCola({ campaignId: vieja!.id })).toEqual([]);
    const [sigue] = await cliente.select({ status: schema.whatsappCampaigns.status }).from(schema.whatsappCampaigns).where(eq(schema.whatsappCampaigns.id, vieja!.id));
    expect(sigue?.status).toBe("borrador");

    const [regla] = await cliente
      .insert(schema.whatsappAutomationRules)
      .values({ kind: "fecha_conmemorativa", name: "zz regla vieja", messageTemplate: "¡Feliz día, {nombre}!", day: 11, month: 11, sendHour: 9, enabled: true, municipalityId: tonalaId })
      .returning({ id: schema.whatsappAutomationRules.id });
    await procesarReglasProgramadas(new Date("2026-11-11T16:00:00Z"));
    expect(await enCola({ ruleId: regla!.id })).toEqual([]);
  });

  it("{{colonia}} «Por identificar» y {{municipio}} «General» no salen en el mensaje", async () => {
    const { crearCampanaWhatsapp, aprobarYEncolarCampana } = await import("@/lib/whatsapp-servicio");
    const { resolveUserNetworkScope } = await import("@/lib/network-hierarchy");
    const rosa = await ciudadano({ tel: "3374000001", nombre: "Rosa Sin Colonia", municipio: "General", colonia: "Por identificar", militancia: "zz_colonia" });
    const juan = await ciudadano({ tel: "3374000002", nombre: "Juan Con Colonia", municipio: "Tonalá", colonia: "Las Pintas", militancia: "zz_colonia" });

    const alcance = await resolveUserNetworkScope(x.u.MA);
    const creada = await crearCampanaWhatsapp(x.actor("MA"), alcance, {
      name: "zz colonia",
      messageTemplate: "Hola {{nombre}}, vecino de la colonia {{colonia}} en {{municipio}}.",
      segmentFilters: { militancia: "zz_colonia" }
    });
    expect(creada.ok).toBe(true);
    const campaignId = (creada as { campaignId: string }).campaignId;
    expect((await aprobarYEncolarCampana(x.actor("MA"), alcance, campaignId)).ok).toBe(true);

    const porFicha = Object.fromEntries((await enCola({ campaignId })).map((f) => [f.contactId, f.texto]));
    expect(porFicha[juan]).toBe("Hola Juan, vecino de la colonia Las Pintas en Tonalá.");
    // El texto exacto: así queda la frase sin colonia ni municipio (por eso la vista previa lo advierte).
    expect(porFicha[rosa]).toBe("Hola Rosa, vecino de la colonia en.");

    // La vista previa dice a cuántos les falta la colonia o el municipio, con los filtros de la pantalla o
    // con los de la campaña guardada; una campaña fuera de alcance o un id mal formado, 404.
    const ruta = await import("../app/api/whatsapp/campanas/route");
    como("MA");
    const conteo = async (cuerpo: unknown) => ruta.POST(peticion("POST", { previewOnly: true, ...(cuerpo as object) }));
    expect(await (await conteo({ segmentFilters: { militancia: "zz_colonia" } })).json()).toMatchObject({ totalElegibles: 2, sinColonia: 1, sinMunicipio: 1 });
    expect(await (await conteo({ campaignId: crypto.randomUUID() })).json()).toMatchObject({ code: "not_found" });
    expect((await conteo({ campaignId: "no-es-uuid" })).status).toBe(404);
    como("AZ");
    expect((await conteo({ campaignId })).status).toBe(404);
  });

  it("se saluda con el nombre de pila aunque la ficha traiga «Ma.» o solo el nombre completo", async () => {
    const { crearCampanaWhatsapp, aprobarYEncolarCampana } = await import("@/lib/whatsapp-servicio");
    const { resolveUserNetworkScope } = await import("@/lib/network-hierarchy");
    const carmen = await ciudadano({ tel: "3374100001", nombre: "MA. DEL CARMEN LÓPEZ RUIZ", pila: null, municipio: "Tonalá", militancia: "zz_saludo" });
    const lupita = await ciudadano({ tel: "3374100002", nombre: "Ma. Guadalupe Torres", pila: "Ma.", municipio: "Tonalá", militancia: "zz_saludo" });
    const jose = await ciudadano({ tel: "3374100003", nombre: "José Luis Hernández", pila: "José Luis", municipio: "Tonalá", militancia: "zz_saludo" });
    const alcance = await resolveUserNetworkScope(x.u.AT);
    const creada = await crearCampanaWhatsapp(x.actor("AT"), alcance, {
      name: "zz saludo",
      messageTemplate: "¡Feliz Navidad, {{nombre}}! 🎄",
      segmentFilters: { militancia: "zz_saludo" }
    });
    const campaignId = (creada as { campaignId: string }).campaignId;
    expect((await aprobarYEncolarCampana(x.actor("AT"), alcance, campaignId)).ok).toBe(true);
    const porFicha = Object.fromEntries((await enCola({ campaignId })).map((f) => [f.contactId, f.texto]));
    expect(porFicha).toEqual({
      [carmen]: "¡Feliz Navidad, MA. DEL CARMEN! 🎄",
      [lupita]: "¡Feliz Navidad, Ma. Guadalupe! 🎄",
      [jose]: "¡Feliz Navidad, José Luis! 🎄"
    });
  });

  // ---------------------------------------------------------------------------------------------
  // Bajas
  // ---------------------------------------------------------------------------------------------

  it("BAJA desde un teléfono con dos fichas: las dos quedan de baja y la siguiente campaña no le escribe", async () => {
    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");
    const { crearCampanaWhatsapp, aprobarYEncolarCampana, encolarMensajeWhatsapp } = await import("@/lib/whatsapp-servicio");
    const { resolveUserNetworkScope } = await import("@/lib/network-hierarchy");
    const cliente = await db();

    // La mamá y su hijo con el mismo celular; la segunda ficha lo guardó con 52 al frente.
    const mama = await ciudadano({ tel: "3375000001", nombre: "Lucía Familia", municipio: "Tonalá", militancia: "zz_familia" });
    const hijo = await ciudadano({ tel: "523375000001", huellaDe: "523375000001", nombre: "Mateo Familia", municipio: "Tonalá", militancia: "zz_familia" });

    expect((await procesarMensajeEntranteWhatsapp({ fromPhone: "3375000001", text: "BAJA", modoSimulacion: true })).intencion).toBe("baja");
    const fichas = await cliente
      .select({ id: schema.contacts.id, baja: schema.contacts.whatsappOptOutAt, optIn: schema.contacts.whatsappOptIn })
      .from(schema.contacts)
      .where(sql`${schema.contacts.id} IN (${mama}, ${hijo})`);
    expect(fichas.every((f) => f.baja !== null && f.optIn === false)).toBe(true);
    const auditoria = await cliente
      .select({ entityId: schema.auditLogs.entityId })
      .from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.action, "whatsapp.opt_out"), sql`${schema.auditLogs.entityId} IN (${mama}, ${hijo})`));
    expect(auditoria.map((a) => a.entityId).sort()).toEqual([mama, hijo].sort());

    // Alguien registra después a la abuela con ese mismo celular: tampoco se le escribe.
    const abuela = await ciudadano({ tel: "3375000001", nombre: "Elena Familia", municipio: "Tonalá", militancia: "zz_familia" });
    const alcance = await resolveUserNetworkScope(x.u.AT);
    const creada = await crearCampanaWhatsapp(x.actor("AT"), alcance, {
      name: "zz familia",
      messageTemplate: "Hola {{nombre}}",
      segmentFilters: { militancia: "zz_familia" }
    });
    const campaignId = (creada as { campaignId: string }).campaignId;
    const aprobada = await aprobarYEncolarCampana(x.actor("AT"), alcance, campaignId);
    expect(aprobada).toMatchObject({ ok: true, encolados: 0 });
    expect(await enCola({ campaignId })).toEqual([]);
    const directo = await encolarMensajeWhatsapp({
      telefono: "3375000001",
      mensaje: "Hola Elena",
      idempotencyKey: `zz-abuela-${crypto.randomUUID()}`,
      priority: 5,
      contactId: abuela
    });
    expect(directo.encolado).toBe(false);

    // Tampoco a mano desde su ficha: 409, sin mensaje «en cola» para siempre, y la ficha dice que dio de baja.
    const rutaMensajes = await import("../app/api/whatsapp/mensajes/route");
    const { estadoWhatsappDeCiudadano } = await import("@/lib/whatsapp-servicio");
    const mensajesAntes = (await cliente.select({ n: sql<number>`count(*)::int` }).from(schema.inboxMessages))[0]!.n;
    como("AT");
    const rManual = await rutaMensajes.POST(peticion("POST", { contactId: abuela, texto: "Hola Elena, ¿le llegó la despensa?" }));
    expect(rManual.status).toBe(409);
    expect(((await rManual.json()) as { code: string }).code).toBe("contacto_dio_baja");
    expect((await cliente.select({ n: sql<number>`count(*)::int` }).from(schema.inboxMessages))[0]!.n).toBe(mensajesAntes);
    expect(await enCola({ contactId: abuela })).toEqual([]);
    expect((await estadoWhatsappDeCiudadano(alcance, abuela))?.dioBaja).toBe(true);
  });

  it("envío a mano: reenviar con la misma clave no repite el mensaje; con la clave de otra persona, 409", async () => {
    const rutaMensajes = await import("../app/api/whatsapp/mensajes/route");
    const cliente = await db();
    const rita = await ciudadano({ tel: "3375100001", nombre: "Rita Reenvío", municipio: "Tonalá" });
    const clientRequestId = crypto.randomUUID();
    const cuerpo = { contactId: rita, texto: "Hola Rita, ¿cómo sigue?", clientRequestId };
    como("AT");
    const primera = (await (await rutaMensajes.POST(peticion("POST", cuerpo))).json()) as { messageId: string; conversationId: string };
    const otraVez = await rutaMensajes.POST(peticion("POST", cuerpo));
    expect(otraVez.status).toBe(201);
    expect(await otraVez.json()).toMatchObject({ messageId: primera.messageId, conversationId: primera.conversationId });
    const delHilo = await cliente.select({ id: schema.inboxMessages.id }).from(schema.inboxMessages).where(eq(schema.inboxMessages.conversationId, primera.conversationId));
    expect(delHilo.map((m) => m.id)).toEqual([primera.messageId]);
    expect((await enCola({ contactId: rita })).length).toBe(1);
    como("MA");
    expect((await rutaMensajes.POST(peticion("POST", cuerpo))).status).toBe(409);
  });

  it("volver a registrarse después de BAJA quita la baja de las fichas del teléfono y lo deja en la auditoría", async () => {
    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");
    const cliente = await db();
    const c = schema.contacts;
    await cliente.update(schema.userProfiles).set({ personalSlug: "zz-registro-at" }).where(eq(schema.userProfiles.id, x.u.AT));
    const fabiola = await ciudadano({ tel: "3375200001", nombre: "Fabiola Familia", municipio: "Tonalá" });
    const fabian = await ciudadano({ tel: "3375200001", nombre: "Fabián Familia", municipio: "Tonalá" });
    // Fabiola ya había aceptado mensajes antes; Fabián nunca.
    await cliente.update(c).set({ whatsappOptInAt: new Date("2026-01-01T00:00:00Z") }).where(eq(c.id, fabiola));
    const escribir = (text: string) => procesarMensajeEntranteWhatsapp({ fromPhone: "3375200001", text, modoSimulacion: true });
    expect((await escribir("BAJA")).intencion).toBe("baja");

    // Después de la baja se registran dos más con ese celular: una que ya aceptó y otra que nunca aceptó.
    const fausto = await ciudadano({ tel: "3375200001", nombre: "Fausto Familia", municipio: "Tonalá" });
    await cliente.update(c).set({ whatsappOptInAt: new Date() }).where(eq(c.id, fausto));
    const flor = await ciudadano({ tel: "3375200001", nombre: "Flor Familia", municipio: "Tonalá" });
    await cliente.update(c).set({ whatsappOptIn: false }).where(eq(c.id, flor));

    expect((await escribir("REGISTRO-zz-registro-at")).respuesta).toContain("registrarte");
    expect((await escribir("Fabiola Familia, col. Centro, Tonalá")).respuesta).toContain("Gracias por registrarte");

    const fichas = Object.fromEntries(
      (
        await cliente
          .select({ id: c.id, baja: c.whatsappOptOutAt, optIn: c.whatsappOptIn })
          .from(c)
          .where(sql`${c.id} IN (${fabiola}, ${fabian}, ${fausto}, ${flor})`)
      ).map((f) => [f.id, f])
    );
    expect([fabiola, fabian, fausto, flor].every((id) => fichas[id]!.baja === null)).toBe(true);
    expect(fichas[fabiola]!.optIn).toBe(true);
    expect(fichas[flor]!.optIn).toBe(false);
    const auditoria = await cliente
      .select({ entityId: schema.auditLogs.entityId, correlationId: schema.auditLogs.correlationId, actorUserId: schema.auditLogs.actorUserId })
      .from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.action, "whatsapp.opt_in"), sql`${schema.auditLogs.entityId} IN (${fabiola}, ${fabian}, ${fausto}, ${flor})`));
    expect(auditoria.map((a) => a.entityId).sort()).toEqual([fabiola, fabian].sort());
    expect(new Set(auditoria.map((a) => a.correlationId)).size).toBe(1);
    expect(auditoria.every((a) => a.actorUserId === null)).toBe(true);
  });

  it("dar de baja una ficha del padrón cancela lo que tenía en la cola de WhatsApp", async () => {
    const { encolarMensajeWhatsapp } = await import("@/lib/whatsapp-servicio");
    const { darDeBajaCiudadano, MOTIVO_FICHA_DADA_DE_BAJA } = await import("@/lib/baja-ciudadano");
    const vecino = await ciudadano({ tel: "3376000001", nombre: "Vicente Baja", municipio: "Tonalá" });
    const otro = await ciudadano({ tel: "3376000002", nombre: "Olga Sigue", municipio: "Tonalá" });
    const encolar = (contactId: string, telefono: string) =>
      encolarMensajeWhatsapp({ telefono, mensaje: "Campaña", idempotencyKey: `zz-baja-${crypto.randomUUID()}`, priority: 5, contactId });
    expect((await encolar(vecino, "3376000001")).encolado).toBe(true);
    expect((await encolar(vecino, "3376000001")).encolado).toBe(true);
    expect((await encolar(otro, "3376000002")).encolado).toBe(true);

    expect(await darDeBajaCiudadano(vecino, x.actor("AT"))).toBe(true);
    const suyas = await enCola({ contactId: vecino });
    expect(suyas.length).toBe(2);
    expect(suyas.every((f) => f.status === "cancelled" && f.lastError === MOTIVO_FICHA_DADA_DE_BAJA)).toBe(true);
    expect((await enCola({ contactId: otro })).map((f) => f.status)).toEqual(["pending"]);
  });

  it("antes de mandar, el worker cancela lo de una ficha inactiva o de un teléfono con BAJA; lo demás sale", async () => {
    const { motivoParaNoEnviar, MOTIVO_FICHA_INACTIVA, MOTIVO_TELEFONO_CON_BAJA } = await import("../../../scripts/whatsapp/antes-de-enviar");
    const cliente = await db();
    const activa = await ciudadano({ tel: "3377000001", nombre: "Alma Activa", municipio: "Tonalá" });
    const inactiva = await ciudadano({ tel: "3377000002", nombre: "Iris Inactiva", municipio: "Tonalá" });
    await cliente.update(schema.contacts).set({ status: "inactive" }).where(eq(schema.contacts.id, inactiva));
    // Dos fichas con el mismo celular; la otra (guardada con 521) pidió la baja.
    const compartida = await ciudadano({ tel: "3377000003", nombre: "Carla Comparte", municipio: "Tonalá" });
    const conBaja = await ciudadano({ tel: "5213377000003", huellaDe: "5213377000003", nombre: "Ciro Comparte", municipio: "Tonalá" });
    await cliente.update(schema.contacts).set({ whatsappOptOutAt: new Date() }).where(eq(schema.contacts.id, conBaja));

    const revisar = (contactId: string | null, telefono: string, priority = 5) =>
      motivoParaNoEnviar(cliente, { priority, contactId, telefono, recipientPhoneHash: huellaDeTelefono(telefono)! });
    expect(await revisar(activa, "3377000001")).toBeNull();
    expect(await revisar(inactiva, "3377000002")).toBe(MOTIVO_FICHA_INACTIVA);
    expect(await revisar(compartida, "3377000003")).toBe(MOTIVO_TELEFONO_CON_BAJA);
    // Las respuestas a quien escribe y los avisos al equipo no pasan por aquí.
    expect(await revisar(compartida, "3377000003", 2)).toBeNull();
    expect(await revisar(null, "3377000003", 3)).toBeNull();
  });

  it("solicitud de brigada por WhatsApp: la cuenta queda con el nombre como lo escribió, sin el correo ni «mi nombre es»", async () => {
    const { procesarMensajeEntranteWhatsapp } = await import("@/lib/whatsapp-bot-servicio");
    const cliente = await db();
    await cliente.update(schema.userProfiles).set({ personalSlug: "zz-lider-uno" }).where(eq(schema.userProfiles.id, x.u.L1));
    const escribir = (text: string) => procesarMensajeEntranteWhatsapp({ fromPhone: "3380000001", text, modoSimulacion: true });
    const cuentasCon = async (correo: string) =>
      cliente
        .select({ displayName: schema.userProfiles.displayName, email: schema.userProfiles.email, status: schema.userProfiles.status })
        .from(schema.userProfiles)
        .where(sql`lower(${schema.userProfiles.email}) = ${correo}`);

    expect((await escribir("UNIRME-zz-lider-uno")).respuesta).toContain("nombre completo");
    // Solo el nombre de pila: se vuelve a pedir, no se crea nada.
    const rCorto = await escribir("Carlos, carlos.ruiz@correo.com");
    expect(rCorto.respuesta).toContain("nombre y apellido");
    expect(await cuentasCon("carlos.ruiz@correo.com")).toEqual([]);
    // NO cancela, como promete el mensaje.
    expect((await escribir("NO")).respuesta).toContain("No se envió ninguna solicitud");
    expect(await cuentasCon("carlos.ruiz@correo.com")).toEqual([]);

    await escribir("UNIRME-zz-lider-uno");
    // Antes de crear la cuenta se le pregunta si su nombre está bien.
    const rBien = await escribir("Mi nombre es Carlos Ruiz y mi correo es Carlos.Ruiz@Correo.com, gracias 🙏");
    expect(rBien.respuesta).toContain("¿Tu nombre es *Carlos Ruiz*?");
    expect(await cuentasCon("carlos.ruiz@correo.com")).toEqual([]);
    // Con NO se corrige solo el nombre; el correo se conserva.
    expect((await escribir("NO")).respuesta).toContain("nombre completo");
    expect((await escribir("Carlos Ruiz López, saludos")).respuesta).toContain("¿Tu nombre es *Carlos Ruiz López*?");
    expect((await escribir("quizá")).respuesta).toContain("Contesta *SI*");
    expect(await cuentasCon("carlos.ruiz@correo.com")).toEqual([]);
    expect((await escribir("SI")).respuesta).toContain("Solicitud enviada");
    expect(await cuentasCon("carlos.ruiz@correo.com")).toEqual([
      { displayName: "Carlos Ruiz López", email: "carlos.ruiz@correo.com", status: "pending" }
    ]);
  });

  // ---------------------------------------------------------------------------------------------
  // Motor de reglas: tandas y alcance municipal
  // ---------------------------------------------------------------------------------------------

  it("una fecha conmemorativa con más fichas que la tanda: la siguiente vuelta encola a las que faltaban", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    const { procesarReglasProgramadas } = await import("@/lib/whatsapp-servicio");

    como("AZ");
    const r = await ruta.POST(
      peticion("POST", { kind: "fecha_conmemorativa", name: "zz Día de Zapopan", messageTemplate: "¡Feliz día, {{nombre}}!", day: 15, month: 9, sendHour: 9 })
    );
    expect(r.status).toBe(201);
    const { id: ruleId } = (await r.json()) as { id: string };
    // La primera por id tiene un teléfono que no sirve: no debe atorar a las demás.
    await ciudadano({ id: "00000000-0000-4000-8000-000000000001", tel: "123", nombre: "Telefono Malo", municipio: "Zapopan" });
    const zapopanos = [
      await ciudadano({ tel: "3378000001", nombre: "Zoe Uno", municipio: "Zapopan" }),
      await ciudadano({ tel: "3378000002", nombre: "Zoe Dos", municipio: "Zapopan" }),
      await ciudadano({ tel: "3378000003", nombre: "Zoe Tres", municipio: "Zapopan" })
    ];
    // Una de Tonalá no recibe la fecha de Zapopan.
    const tonalteca = await ciudadano({ tel: "3378000004", nombre: "Tere Tonalá", municipio: "Tonalá" });

    const quince = new Date("2026-09-15T16:00:00Z");
    await procesarReglasProgramadas(quince, { tamanoDeTanda: 2 });
    expect((await enCola({ ruleId })).length).toBe(2);
    await procesarReglasProgramadas(new Date("2026-09-15T16:01:00Z"), { tamanoDeTanda: 2 });
    const todas = await enCola({ ruleId });
    expect(todas.map((f) => f.contactId).sort()).toEqual([...zapopanos].sort());
    expect(todas.map((f) => f.texto).sort()).toEqual(["¡Feliz día, Zoe!", "¡Feliz día, Zoe!", "¡Feliz día, Zoe!"]);
    expect(todas.some((f) => f.contactId === tonalteca)).toBe(false);
    await procesarReglasProgramadas(new Date("2026-09-15T16:02:00Z"), { tamanoDeTanda: 2 });
    expect((await enCola({ ruleId })).length).toBe(3);
  });

  it("la agenda de la mañana saluda con el nombre de la cuenta y una regla municipal solo llega a su municipio", async () => {
    const { procesarReglasProgramadas } = await import("@/lib/whatsapp-servicio");
    const cliente = await db();
    const [rol] = await cliente.select({ id: schema.roles.id }).from(schema.roles).where(eq(schema.roles.key, "territorial_coordinator"));
    const cuenta = async (nombre: string, municipio: string, tel: string) => {
      const id = crypto.randomUUID();
      await cliente.insert(schema.userProfiles).values({
        id,
        email: `zz-agenda-${id.slice(0, 6)}@prueba.local`,
        displayName: nombre,
        roleId: rol!.id,
        status: "active",
        municipality: municipio,
        phone: tel,
        phoneHash: huellaDeTelefono(tel),
        whatsappVerifiedPhoneHash: huellaDeTelefono(tel),
        whatsappVerifiedAt: new Date()
      });
      return id;
    };
    const ana = await cuenta("Lic. Ana López", "Tonalá", "3379000001");
    const zeta = await cuenta("Zeta Zapopan", "Zapopan", "3379000002");

    const [regla] = await cliente
      .insert(schema.whatsappAutomationRules)
      .values({
        kind: "agenda_diaria",
        name: "zz agenda de Tonalá",
        messageTemplate: "Buenos días, {{nombre}}. Tienes {{resumen}} en tu Agenda de Jalisco OS. Revísala en {{enlace}}",
        sendHour: 8,
        enabled: true,
        municipalityId: tonalaId
      })
      .returning({ id: schema.whatsappAutomationRules.id });

    await procesarReglasProgramadas(new Date("2026-10-05T15:00:00Z")); // 9:00 en Jalisco
    const filas = await enCola({ ruleId: regla!.id });
    expect(filas.map((f) => f.userProfileId)).toEqual([ana]);
    expect(filas[0]!.texto).toMatch(/^Buenos días, Ana\. Tienes 1 actividad\(es\) vencida\(s\) y 1 próxima\(s\)/);
    expect(filas.some((f) => f.userProfileId === zeta)).toBe(false);

    // La regla estatal de siempre sí le llega a las dos, cada una con su nombre.
    const estatal = await enCola({ ruleId: await reglaPorOmision("agenda_diaria") });
    expect(estatal.find((f) => f.userProfileId === zeta)?.texto).toMatch(/^Buenos días, Zeta\. /);
  });

  it("la alerta de Logística saluda por su nombre y no dice «General» en el aviso de una bodega estatal", async () => {
    const ruta = await import("../app/api/whatsapp/reglas/route");
    const { procesarReglasProgramadas } = await import("@/lib/whatsapp-servicio");
    const cliente = await db();
    const cuenta = async (nombre: string, rol: string, municipio: string | null, tel: string) => {
      const [r] = await cliente.select({ id: schema.roles.id }).from(schema.roles).where(eq(schema.roles.key, rol));
      const id = crypto.randomUUID();
      await cliente.insert(schema.userProfiles).values({
        id,
        email: `zz-stock-${id.slice(0, 6)}@prueba.local`,
        displayName: nombre,
        roleId: r!.id,
        status: "active",
        ...(municipio ? { municipality: municipio } : {}),
        phone: tel,
        phoneHash: huellaDeTelefono(tel),
        whatsappVerifiedPhoneHash: huellaDeTelefono(tel),
        whatsappVerifiedAt: new Date()
      });
      return id;
    };
    // Ana administra Tonalá; Gilberto es de dirección y quedó en General (sin municipio escrito).
    const ana = await cuenta("Ana Bodega Ruiz", "admin", "Tonalá", "3383000001");
    const gilberto = await cuenta("Lic. Gilberto Estatal", "direction", null, "3383000002");
    const bodega = async (name: string, municipalityId: string) =>
      (await cliente.insert(schema.warehouses).values({ name, municipalityId }).returning({ id: schema.warehouses.id }))[0]!.id;
    const deTonala = await bodega("Bodega Tonalá", tonalaId);
    const general = await bodega("Bodega General", generalId);
    await cliente.insert(schema.inventoryItems).values([
      { warehouseId: deTonala, sku: "zz-desp", name: "Despensa", category: "zz", quantity: 3, minQuantity: 5 },
      { warehouseId: general, sku: "zz-agua", name: "Agua", category: "zz", quantity: 1, minQuantity: 4 }
    ]);

    const idStock = await reglaPorOmision("stock_bajo");
    como("MA");
    const r = await ruta.PATCH(peticion("PATCH", { id: idStock, enabled: true, messageTemplate: "Hola {{nombre}}. Aviso de Logística ({{municipio}}): {{resumen}}" }));
    expect(r.status).toBe(200);

    await procesarReglasProgramadas(new Date("2026-10-06T16:00:00Z")); // 10:00 en Jalisco
    const filas = await enCola({ ruleId: idStock });
    expect(filas.filter((f) => f.userProfileId === ana).map((f) => f.texto)).toEqual([
      "Hola Ana. Aviso de Logística (Tonalá): Despensa en Bodega Tonalá tiene 3 unidad(es) (mínimo 5)"
    ]);
    expect(filas.filter((f) => f.userProfileId === gilberto).map((f) => f.texto)).toEqual([
      "Hola Gilberto. Aviso de Logística: Agua en Bodega General tiene 1 unidad(es) (mínimo 4)"
    ]);
  });
});
