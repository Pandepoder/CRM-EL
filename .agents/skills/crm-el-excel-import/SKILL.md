---
name: crm-el-excel-import
description: >-
  Audita, valida y diagnostica archivos Excel (.xlsx) antes de subirlos a /crm/importar en Jalisco OS (CRM-EL),
  y guía el mantenimiento seguro del importador de ciudadanos, sus utilidades/apoyos (`contact_utilities`) y la
  geocodificación en OpenStreetMap. Usar cuando el usuario pida revisar si un .xlsx es compatible, diagnosticar
  filas rechazadas/repetidas o modificar el flujo de importación de ciudadanos desde Excel.
---

# Importación de ciudadanos desde Excel (CRM-EL)

Usa esta skill para evaluar libros `.xlsx` reales con las **mismas reglas y librerías** que ejecuta `/crm/importar`, verificar cuántas utilidades/apoyos se registrarán en `contact_utilities` y mantener el importador sin regresiones.

## Flujo de auditoría en 3 pasos

1. **Ejecutar el auditor contra el `.xlsx` real** desde la raíz del repositorio:

   ```powershell
   pnpm exec tsx .agents/skills/crm-el-excel-import/scripts/auditar-excel.mts "<ruta-del-archivo.xlsx>"
   ```

   - Agrega `--muestras` solo si necesitas ver hasta 5 ejemplos de error en consola (nunca guardes la salida en archivos del repositorio).
   - El script está en [auditar-excel.mts](./scripts/auditar-excel.mts) e importa directamente `read-excel-file/node`, `apps/web/src/lib/importar-ciudadanos.ts` y `apps/web/src/lib/utilidades-ciudadano.ts`.

2. **Revisar el reporte hoja por hoja y combinado:**
   - Hojas compatibles automáticamente vs hojas que requieren **mapeo manual de columnas** en `/crm/importar` (por ejemplo `Column 1` -> `Nombre`).
   - Conteo de `listos` (con detalle de cuántos vienen sin teléfono, sin domicilio, con utilidad y con segundo teléfono), `repetidos` (dentro de la hoja y entre hojas) y `errores` reales.
   - Menciones de otros municipios detectables automáticamente en domicilio/colonia (recuerda: un administrador municipal solo puede importar a su municipio).

3. **Confirmar reglas de negocio y pruebas** si se modifica el importador:
   - Consulta las fichas de `/crm/importar` y `/crm/contacts/[id]` en `docs/MAPA_DE_PANTALLAS.md`.
   - Cubre cualquier cambio en `apps/web/src/lib/importar-ciudadanos.test.ts`, `apps/web/src/lib/utilidades-ciudadano.test.ts` y `apps/web/tests/importar-ciudadanos.test.ts`.

## Mapa del importador y utilidades

| Responsabilidad | Archivo |
|---|---|
| Lectura `.xlsx` multi-hoja, selector de pestaña y mapeo manual | `apps/web/app/(shell)/crm/importar/ImportarClient.tsx` |
| Carga de página y pendientes de ubicar | `apps/web/app/(shell)/crm/importar/page.tsx` |
| Columnas, teléfonos (incl. notación científica y 2 en celda), `N/A`, colonias | `apps/web/src/lib/importar-ciudadanos.ts` |
| Revisión, municipio embebido, guardado en tandas y ubicación OSM | `apps/web/src/lib/importar-ciudadanos-servicio.ts` |
| Validación HTTP y sesión/rol | `apps/web/src/lib/importar-ciudadanos-api.ts` |
| Dominio de utilidades/apoyos (tinacos o cualquier objeto futuro) | `apps/web/src/lib/utilidades-ciudadano.ts` |
| Servicio BD de utilidades (`contact_utilities`, migración `0031`) | `apps/web/src/lib/utilidades-ciudadano-servicio.ts` |
| APIs y tarjeta en ficha del ciudadano | `apps/web/app/api/crm/contacts/[id]/utilidades/**`, `apps/web/src/components/UtilidadesDelCiudadano.tsx` |
| Buscador Nominatim y catálogo de colonias | `apps/web/src/lib/osm-search.ts`, `apps/web/src/lib/territorio-del-alta.ts` |

## Reglas e invariantes a vigilar

- **Nunca pasar `parseNumber: (texto) => texto` a `read-excel-file`:** Excel guarda números en XML como `3.31234567E9`; desactivar el parseo numérico provoca que se pierdan teléfonos o se corrompan silenciosamente. Además `telefonoDeDiezDigitos` protege defensivamente contra notación científica en texto.
- **Campos mínimos:** cada renglón requiere **Nombre** y al menos **teléfono (10 dígitos)** o **domicilio** (los valores `N/A`, `S/N`, `-` se limpian como vacíos). Un teléfono mal tecleado (ej. 8, 9 u 11 dígitos) siempre es error.
- **Utilidades extensibles:** las columnas de producto/apoyo se guardan en `contact_utilities` (idempotentes por `client_request_id`) y también en la nota inicial; desde la ficha `/crm/contacts/[id]` se puede registrar cualquier objeto futuro.
- **Geocodificación Nominatim (`ubicarPorDomicilio`):** 1 consulta cada `1.5 s`, tope de `300/hora` por usuario y candado global. Solo se encolan quienes traen calle sin coordenadas.

## Privacidad

- Nunca copies archivos `.xlsx` con ciudadanos reales dentro del repositorio ni pegues listas de nombres, teléfonos o domicilios en commits, pruebas o documentación.
- Las pruebas nuevas deben usar datos sintéticos (`zz ...`, teléfonos ficticios `330000...`).
