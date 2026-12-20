---
name: crm-el-cambios-seguros
description: >-
  Listas de verificación para crear o modificar pantallas, rutas de API, permisos/alcances, migraciones SQL,
  formularios sin señal, capas del mapa y reglas de privacidad en Jalisco OS (CRM-EL). Usar antes y durante
  cualquier cambio de código en apps/web, packages/ o db/migrations/.
---

# Cambios seguros en Jalisco OS (CRM-EL)

Usa las listas de verificación de esta skill para no romper fronteras de módulos, permisos por alcance, privacidad ni migraciones.

## Pre-chequeo obligatorio (antes de editar)

1. **Si tocas una pantalla:** lee primero su ficha en `docs/MAPA_DE_PANTALLAS.md`.
2. **Si cambias permisos de una ruta de API:** busca **todas sus llamadas** en el repositorio (varias pantallas comparten rutas).
3. **Respeta las fronteras del monolito modular:** `scripts/check-module-boundaries.mjs` bloquea imports directos de `infrastructure` desde `apps/`, imports cruzados entre módulos fuera de `contracts`, y accesos indebidos a `projections` u `outbox`.
4. **No quites información ni rompas enlaces viejos:** una pantalla retirada debe redirigir a donde quedó su contenido y registrarse en `EXCEPCIONES` de `tests/unit/capacidades.test.ts`.
5. **Control de cambios:** nunca `git add -A`, ni commit ni PR sin solicitud expresa del dueño.

## Recetas y archivos obligatorios

### 1. Pantalla nueva o modificada
- [ ] Página en `apps/web/app/(shell)/<pantalla>/page.tsx` usando `await requirePageAccess("/<pantalla>")` (nunca `requirePageRole`).
- [ ] Alta de ruta y roles en `packages/ui/capacidades.ts` (`ACCESO_A_PANTALLAS`).
- [ ] Si va en el menú: entrada en `packages/ui/role-home.ts` (`entrada(...)`) e ícono en `getIconForNavKey` (`packages/ui/AppShell.tsx`). Si entra al «+» o a «Primeros pasos», actualizar `packages/ui/boton-mas.ts`.
- [ ] Actualizar ficha en `docs/MAPA_DE_PANTALLAS.md`.
- [ ] Teléfono primero: sin desborde a `375 px`, botones táctiles `>= 44 px` (`min-h-11`), ventanas/modales `z-[110]`, textos en español de todos los días y cero botones/campos de adorno.
- [ ] Validar con pruebas `capacidades`, `menu-claro`, `sin-adorno` (y `atajos-por-rol` si aplica).

### 2. Ruta de API y lógica de negocio
- [ ] La ruta (`apps/web/app/api/.../route.ts`) solo valida sesión (`actorFromSession` -> `401`), permisos (`403`), formato de UUID (`esUuid` -> `404`) y cuerpo (Zod -> `400`), y delega en `apps/web/src/lib/*-servicio.ts`.
- [ ] Pasar siempre `UserNetworkScope` (`resolveUserNetworkScope` en `apps/web/src/lib/network-hierarchy.ts`). Un alcance vacío ve **nada**, jamás «sin filtro».
- [ ] Separar «ver» (`contact-visibility.ts`, `incident-visibility.ts`, `alcance-municipal.ts`, `perfil.ts`) de «trabajar» (`commandUserIds`, `condicionParaTrabajarPorAutor`, `permisos-incidencias.ts`, `permisos-equipos.ts` -> `403` «Solo consulta»).
- [ ] ID fuera de alcance o mal formado -> **`404`**, nunca `403`.
- [ ] Si crea registros: aceptar `clientRequestId` (idempotente: reenvío = `200`, clave de otro actor = `409`).
- [ ] Si anota auditoría en `audit_logs`: registrar la etiqueta y grupo de la acción en `apps/web/src/lib/auditoria-acciones.ts` (solo números/metadatos, nunca PII).

### 3. Migración SQL (solo aditiva e idempotente)
- [ ] Crear a mano `db/migrations/NNNN_slug.sql` con sentencias aditivas e idempotentes (`IF NOT EXISTS`).
- [ ] Agregar su entrada en `db/migrations/meta/_journal.json` (`idx` consecutivo, `when` mayor al anterior, `tag` exacto).
- [ ] Sincronizar `packages/shared/database/schema.ts`.
- [ ] Restricciones nuevas (`CHECK`, `NOT NULL`): usar `NOT VALID` dentro de `DO $$ ... IF NOT EXISTS (SELECT 1 FROM pg_constraint ...) ... END $$;` y añadir una prueba dedicada (porque `esquema-vs-migraciones` solo revisa tablas y columnas).
- [ ] Probar en base desechable o copia (`scripts/local/migrar-simulacro.mts`), **nunca en `tonala_os`**.

### 4. Formulario de campo sin señal
- [ ] Agregar el tipo en `TipoDeEnvio` (`apps/web/src/lib/cola-de-envios.ts`).
- [ ] Enviar con `enviarOEncolar` + `clientRequestId` (`nuevaClave`) y confirmar al usuario con `avisar` (`apps/web/src/lib/avisos.ts`).
- [ ] Cubrir en `cola-de-envios.test.ts` y en la integración de la ruta.

### 5. Capa del mapa
- [ ] Gancho en `apps/web/app/(shell)/mapa/capas.ts`, globo en `mapa/html.ts` y ruta `GET /api/map/<capa>` acotada al alcance y sin filtrar nombres fuera de permiso.
- [ ] Cubrir en `mapa/html.test.ts` y matriz de permisos de la ruta.

## Invariantes de privacidad (no negociables)

- **Campos cifrados (`encryptedText`):** nombres, teléfono, correo, domicilio, colonia, municipio escrito, profesión e intereses. **`contacts.display_name` va en claro** para búsqueda: controla siempre quién recibe `display_name`.
- **Recorte en servidor:** los nombres fuera de alcance se reemplazan en el servidor («un vecino», «Otra estructura», «Ciudadano del padrón»); ocultar solo en el cliente es insuficiente.
- **Listas vs ficha:** en listados, como máximo nombre y colonia; teléfono, correo y domicilio solo en la ficha.
- **Cero PII en URL:** búsquedas y teléfonos viajan en el cuerpo de un `POST` (ejemplo: `POST /api/incidencias/consulta`, `POST /api/directorio/consulta`), nunca en query strings.
- **Sin oráculo público:** el registro por QR sin sesión nunca revela si un teléfono ya existe (`registro-publico-sin-oraculo.test.ts`).
