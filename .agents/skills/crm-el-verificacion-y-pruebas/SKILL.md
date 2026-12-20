---
name: crm-el-verificacion-y-pruebas
description: >-
  Guía la verificación, ejecución de pruebas unitarias, integración con base desechable, matriz de 6 perfiles,
  mutaciones, compilación y validación móvil (375 px) en Jalisco OS (CRM-EL). Usar cuando se validen cambios,
  se escriban nuevas pruebas o se prepare una entrega antes de pedir revisión al dueño.
---

# Verificación y pruebas en Jalisco OS (CRM-EL)

Aplica esta secuencia para validar cambios sin dañar la base local ni omitir controles de permisos, privacidad o móvil.

## 1. Compuertas de validación (de rápida a completa)

| Nivel | Comando | Cuándo usarlo |
|---|---|---|
| Rápida (sin BD) | `pnpm validate:unit` | Cambios de lógica pura, UI, utilidades o documentación/skills (`tsc`, `tsc -p apps/web`, `eslint .`, `check-module-boundaries.mjs`, `test:unit`). |
| Base local | `pnpm db:start` | Antes de correr pruebas de integración (Docker en `127.0.0.1:54329`). |
| Completa (como CI) | `pnpm validate` | Cualquier cambio de rutas, servicios, esquema, permisos o integración. |
| CI en BD vacía desechable | `node scripts/local/como-ci.mjs` | Confirmación local idéntica a CI sobre una base limpia. |
| Compilación producción | `pnpm web:build` | Siempre antes de dar por terminado un cambio web (**detén antes `next dev`** para evitar conflictos en `.next`). |
| Mutaciones | `python scripts/local/mutaciones.py` | Confirmar que fallos inducidos ponen al menos una prueba en rojo. |

## 2. Reglas críticas de base de datos y Git

- **Nunca ejecutes migraciones ni reseteos contra `tonala_os`.** Las pruebas de integración deben usar `crearBaseDesechable` (`apps/web/tests/base-desechable.ts`), y las pruebas locales de migración van en la copia de simulacro (`scripts/local/migrar-simulacro.mts`).
- **Nunca subas ni modifiques como versionado `scripts/local/` ni `docs/auditoria/`.**
- **Sin commit ni PR hasta que el dueño lo pida.** Nunca uses `git add -A`.

## 3. Estándar obligatorio de pruebas por tipo de cambio

1. **Unidad (`apps/web/src/lib/*.test.ts` y `tests/unit/`):**
   - Cubre lógica sin BD y casos borde (validaciones, formatos, filtros).
   - Vigila las pruebas estructurales del repo:
     - `tests/unit/capacidades.test.ts` (`requirePageAccess`, nunca `requirePageRole`)
     - `tests/unit/menu-claro.test.ts` y `tests/unit/atajos-por-rol.test.ts`
     - `tests/unit/sin-adorno.test.ts` (ningún botón o campo sin función real)
     - `tests/unit/auditoria-acciones.test.ts` (toda acción registrada en `audit_logs` tiene etiqueta en `auditoria-acciones.ts`)
2. **Integración y matriz de 6 perfiles (`apps/web/tests/`):**
   - Usa `crearBaseDesechable` y la estructura compartida `apps/web/tests/estructura-de-prueba.ts` (Maestro, Admin Tonalá, Admin Zapopan, Dirección, Líder, Capturista, Brigadista).
   - Simula sesión con `vi.mock("@/lib/api-helpers")` devolviendo `actorFromSession`.
   - Prueba siempre **quién SÍ puede y quién NO puede**, incluyendo:
     - Sin sesión -> `401`.
     - Rol sin permiso o modo «Solo consulta» -> `403`.
     - ID fuera del alcance o UUID mal formado (`esUuid`) -> **`404`**, nunca `403`.
     - Reenvío idempotente con el mismo `clientRequestId` -> `200` sin duplicar; clave de otra persona -> `409`.
3. **Privacidad sobre la respuesta cruda:**
   - Inspecciona el texto JSON completo (`await r.text()`) para verificar que no se filtren nombres, teléfonos, correos ni domicilios fuera del alcance.
4. **Esquema contra migraciones:**
   - `tests/integration/esquema-vs-migraciones.test.ts` valida tablas y columnas contra `packages/shared/database/schema.ts`, pero **no** detecta `NOT NULL` ni restricciones `CHECK`: escribe una prueba dedicada para cada restricción nueva.

## 4. Verificación en navegador (teléfono primero)

- Prueba siempre contra **`next start`** (compilado con `pnpm web:build`), nunca contra `next dev` (en desarrollo la compilación bajo demanda produce falsos 404).
- Obtén sesiones de prueba vía API con `scripts/local/sesion-de-prueba.mjs`; **nunca escribas contraseñas en el navegador**.
- Revisa en **375 px** (sin desborde horizontal, objetivos táctiles >= 44 px / `min-h-11`, modales `z-[110]`, textos en español cotidiano) y en escritorio, contando toques.
