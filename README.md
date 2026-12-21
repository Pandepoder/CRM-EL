# Tonalá OS - Suite Integral de Gestión Territorial y Electoral

![Version](https://img.shields.io/badge/version-1.3.0--production-blue.svg)
![Build](https://img.shields.io/badge/build-passing-brightgreen.svg)
![Next.js](https://img.shields.io/badge/Next.js-15.5-black.svg)
![React](https://img.shields.io/badge/React-19-blue.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6.svg)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791.svg)
![Drizzle ORM](https://img.shields.io/badge/Drizzle_ORM-0.31-C5F74F.svg)
![Docker](https://img.shields.io/badge/Docker-Ready-2496ED.svg)

**Tonalá OS** es una plataforma ERP/CRM territorial y electoral de grado institucional diseñada para la coordinación de campañas, administración de brigadas, trazabilidad en territorio, cartografía seccional (INE) y atención inmediata de incidencias ciudadanas en el Área Metropolitana de Guadalajara (AMG).

---

## Tabla de Contenidos
- [Características Principales](#características-principales)
- [Stack Tecnológico](#stack-tecnológico)
- [Requisitos Previos](#requisitos-previos)
- [Instalación Local Rápida](#instalación-local-rápida-3-minutos)
- [Limpieza y Preparación de Base de Datos para Producción](#limpieza-y-preparación-de-base-de-datos-para-producción)
- [Despliegue en Producción (VPS / Hostinger / Cloud)](#despliegue-en-producción-vps--hostinger--cloud)
- [Respaldos y Restauración](#respaldos-y-restauración)
- [Scripts Disponibles](#scripts-disponibles-en-el-proyecto)
- [Arquitectura y Seguridad](#arquitectura-y-seguridad)

---

## Características Principales

### 1. Cartografía Inteligente Metropolitano (AMG) y GPS en Campo
- **Polígonos Oficiales INE:** Cobertura de secciones electorales en Tonalá (46 secciones clave), Guadalajara, Zapopan, San Pedro Tlaquepaque, Tlajomulco, El Salto y Zapotlanejo.
- **Geocodificación Inversa Automática:** Detección de calle, colonia, código postal y municipio en tiempo real con OpenStreetMap y algoritmos geoespaciales Turf.js.
- **Geolocalización GPS Móvil (`Mi ubicación`):** Marcador pulsante en tiempo real con zoom asistido para brigadistas operando en la calle.
- **Agrupamiento Inteligente (Clustering):** Manejo fluido de miles de marcadores territoriales con colores diferenciados por prioridad y estatus.

### 2. Incidencias: lo que pasa en la calle
- **Una sola pantalla** con tres vistas: *Por atender*, *Cerradas* y *Todas*. Chips para lo urgente: por aceptar, sin asignar, más de 7 días, sin sección, asignadas a mí. El buscador no deja el texto en la dirección web.
- **Asignar, cambiar sección o estado** en hojas que suben desde abajo, a un toque en el teléfono. Quien reportó y quien atiende salen con nombre solo dentro de la estructura de quien mira («Otra estructura» si no).
- **Avisar de una incidencia:** capturistas y brigadistas avisan de un bache o una fuga; el aviso entra «por aceptar» y lo aceptan quienes coordinan su brigada.
- En el mapa, «Ver en el mapa» centra y abre la incidencia; desde ahí también se exporta a CSV.

### 3. Directorio y ficha del ciudadano
- Alta en pocos toques: ubicación con GPS, sección filtrada por municipio, aviso de teléfono repetido; también sin señal.
- Ficha con Llamar, WhatsApp y Cómo llegar, sus visitas y actividades, y **lo que ha pedido** (Escucha Social).
- Filtro «Registrados por…» para ver todo lo que dio de alta una persona de tu estructura. Exportación CSV con tope y en la auditoría.
- Datos personales cifrados (teléfono, correo, domicilio, colonia, profesión e intereses, entre otros); las listas enseñan nombre y colonia, lo demás solo en la ficha.

### 4. Estructura, Escucha Social, Logística y equipos
- **Estructura Electoral:** cobertura por sección (coordinación, RG y RC contra las casillas estimadas), qué falta en cada una y «Nombrar», «Cambiar» o «Quitar» en una hoja. Un RC puede ser un ciudadano del padrón, no solo una cuenta del sistema.
- **Escucha Social y Gestiones:** lo que piden los vecinos, ligado a su ficha, en el mapa (capa «Peticiones», sin nombres) y sin señal. Administración puede turnarlo a una dependencia con folio.
- **Logística e Inventarios:** qué hay en el almacén, qué se está acabando, qué tiene cada persona y el historial completo; entregar, resurtir, devoluciones con tope, editar y archivar. Lo de otra estructura sale sumado, sin nombres.
- **Equipos y perfiles:** el tablero de equipos, el perfil de cada persona con sus equipos reales, sus últimos ciudadanos y actividades, y «Mi perfil → Seguridad» para cambiar nombre y contraseña.
- Qué ve cada rol y por qué: [`CLAUDE.md`](CLAUDE.md) y [`docs/MAPA_DE_PANTALLAS.md`](docs/MAPA_DE_PANTALLAS.md).

### 5. Fácil de usar para quien nunca usó un CRM
- **«Mi día»:** meta del día, racha semanal, insignias y el total de la semana del equipo (sin nombres). Quien coordina puede ponerle una meta del día a su gente.
- **En la calle:** Llamar, WhatsApp y Cómo llegar en cada ficha; registrar el resultado de una visita en pocos toques, también sin señal (se envía solo al volver la conexión).
- **Registro rápido:** «usar mi ubicación» llena el domicilio, la sección se filtra por municipio y el teléfono repetido se avisa al escribirlo.
- **Resumen por meta propia:** medallas por los días de la semana con la meta cumplida, no por lugar en la lista.
- **Reportar un problema:** desde el menú o desde el propio aviso de error, en tres toques y con captura opcional; administración lo revisa en «Problemas reportados» y la persona ve la respuesta.
- **Directorio e importación Excel:** alta rápida en campo, utilidades y apoyos por ciudadano (`contact_utilities`) e importador `.xlsx` multi-hoja con mapeo manual y geocodificación OSM (`/crm/importar`).
- **WhatsApp automatizado (`/whatsapp`, modo QR temporal hasta nuevo aviso):** recepción e interpretación de mensajes (reglas locales + Gemini multimodal opcional con audios y fotos), altas/apoyos/incidencias con confirmación, vinculación del equipo por código de 6 dígitos en `/perfil`, activación segura en `/activar-cuenta`, alertas en tiempo real, cumpleaños y fechas conmemorativas. Opera temporalmente con Baileys (QR gratuito) y está listo para migrar a Meta Cloud API cambiando `WHATSAPP_PROVIDER=meta` en `.env`. Ver [`docs/WHATSAPP_AUTOMATIZADO.md`](docs/WHATSAPP_AUTOMATIZADO.md).
- Detalle, decisiones y pruebas: [`docs/PLAN_EXPERIENCIA_SENCILLA.md`](docs/PLAN_EXPERIENCIA_SENCILLA.md) y [`docs/WHATSAPP_AUTOMATIZADO.md`](docs/WHATSAPP_AUTOMATIZADO.md).

---

## Stack Tecnológico

| Capa | Tecnología |
| :--- | :--- |
| **Frontend & Backend** | Next.js 15 (App Router, Server Actions, Route Handlers) + React 19 |
| **Lenguaje** | TypeScript 5.8 (Estricto con contratos compartidos) |
| **Base de Datos** | PostgreSQL 16 + Drizzle ORM |
| **Mapas & Geoespacial** | Leaflet + Turf.js + OpenStreetMap Nominatim |
| **Seguridad & Sesiones** | Argon2id + iron-session (Cifrado AES-256-GCM) |
| **Contenedores & Proxy** | Docker, Docker Compose y Caddy (HTTPS automático con Let's Encrypt) |

---

## Requisitos Previos

Asegúrate de tener instalado en tu computadora o servidor:
- **Node.js:** Versión 24 o superior (la misma que usan el `Dockerfile` y la CI).
- **pnpm:** Versión 9.x, 10.x o 11.x (`corepack enable` o `npm i -g pnpm`).
- **Docker & Docker Compose:** (Para la base de datos PostgreSQL local o despliegue en servidor).
- **Git**

---

## Instalación Local Rápida (3 minutos)

### 1. Clonar el Repositorio
```bash
git clone https://github.com/Pandepoder/CRM-EL.git
cd CRM-EL
```

### 2. Instalar Dependencias
```bash
pnpm install
```

### 3. Configurar Variables de Entorno
Copia la plantilla de configuración:
```bash
cp .env.example .env
```

Genera las dos llaves secretas. Los valores que trae `.env.example` son de ejemplo y la
aplicación los rechaza: con la llave de cifrado de ejemplo el servidor arranca, pero no puede
guardar ningún ciudadano ni ninguna cuenta nueva (cada alta responde 500).
```bash
sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=$(openssl rand -base64 32)|" .env
sed -i "s|^DATABASE_ENCRYPTION_KEY=.*|DATABASE_ENCRYPTION_KEY=$(openssl rand -hex 16)|" .env
```
En macOS, `sed -i` necesita un argumento vacío: `sed -i '' "s|...|...|" .env`.

Copia además el mismo archivo dentro de `apps/web/`:
```bash
cp .env apps/web/.env
```

**Las dos copias son necesarias.** Los scripts `pnpm db:*` cargan el `.env` de la
raíz con `dotenv`, pero `pnpm web:dev` ejecuta `next dev` con el directorio de
trabajo en `apps/web/`, y Next.js solo lee los archivos `.env` de esa carpeta.
Si falta la segunda copia el servidor arranca de todos modos, pero cada ruta
responde 500 y en la consola aparece `Invalid environment configuration:
DATABASE_URL: Invalid input; ...` junto con `SESSION_SECRET must be set with at
least 32 characters.`. Cuando cambies un valor, actualiza ambos archivos (los dos
están cubiertos por `.gitignore`).

> Esto solo aplica al desarrollo local. En producción `docker compose` inyecta las
> variables al contenedor `web` desde el `.env` de la raíz, así que ahí basta un
> único archivo.

### 4. Levantar Base de Datos y Sembrar Datos de Desarrollo
```bash
# Iniciar contenedor de PostgreSQL en Docker:
pnpm db:start

# Aplicar migraciones del esquema:
pnpm db:migrate

# Cargar la cartografía oficial del INE (3,787 secciones de Jalisco):
pnpm db:load-jalisco

# Sembrar usuarios de prueba y catálogos base:
pnpm db:seed
```

`pnpm db:load-jalisco` no es opcional. Con él, cada incidencia, actividad y ciudadano queda en
la sección electoral que realmente contiene su punto. Sin él, la base solo tiene contornos
aproximados de unas cuantas secciones y los registros caen en secciones equivocadas.

En una base recién creada, `pnpm db:migrate` imprime el aviso `NO HAY ADMINISTRADOR
MAESTRO`. En desarrollo es esperado: todavía no existe ningún usuario. Después de
`pnpm db:seed`, la cuenta `admin@pruebas.local` queda como administrador maestro.

### 5. Iniciar Servidor de Desarrollo
```bash
pnpm web:dev
```
Abre tu navegador en [http://localhost:3000](http://localhost:3000).

> **Usuarios de prueba:**
> `pnpm db:seed` crea un usuario por rol, todos con el dominio reservado `.local`, y genera
> una contraseña aleatoria distinta en cada ejecución que imprime al terminar. No hay ninguna
> contraseña que configurar ni que compartir.
>
> - **Administrador:** `admin@pruebas.local`
> - **Coordinador Territorial:** `coordinador@pruebas.local`
> - **Capturista:** `capturista@pruebas.local`
> - **Brigadista:** `responsable@pruebas.local`
> - **Dirección:** `direccion@pruebas.local`
>
> Si necesitas una contraseña estable —por ejemplo para los scripts sueltos de `scripts/`
> que entran por HTTP— siembra con `SEED_USER_PASSWORD=... pnpm db:seed`.
>
> `pnpm db:seed` pide confirmación explícita del nombre de la base si `DATABASE_URL` no
> apunta a `localhost`: reescribe la contraseña de cualquier usuario que ya exista con esos
> correos.

---

## Limpieza y Preparación de Base de Datos para Producción

Antes de lanzar el sistema en una campaña real o servidor de producción, debes vaciar todos los datos ficticios y sembrar únicamente la estructura limpia:

```bash
# Ejecuta el limpiador de producción:
pnpm db:clean
```

**¿Qué hace `pnpm db:clean`?**
1. **Borra al 100%:** Contactos de prueba, incidencias ficticias, visitas simuladas, cuadrillas temporales y logs de prueba.
2. **Carga los catálogos oficiales:** Todos los roles de seguridad, catálogo de colonias y polígonos de secciones electorales metropolitanas (INE).
3. **Crea la cuenta Administrador Maestro:** Utiliza las variables `ADMIN_EMAIL` y `ADMIN_PASSWORD` definidas en tu archivo `.env`.

---

## Despliegue en Producción (VPS / Hostinger / Cloud)

El proyecto incluye soporte nativo con **Docker Compose y servidor web Caddy** para emisión automática de certificados SSL (HTTPS gratuito).

### 1. En tu Servidor Remoto (Ubuntu / Debian VPS):
```bash
# Instalar Docker si no lo tienes:
curl -fsSL https://get.docker.com | sh

# Clonar el proyecto:
git clone https://github.com/Pandepoder/CRM-EL.git
cd CRM-EL

# Crear tu archivo de entorno de producción.
# IMPORTANTE: debe llamarse exactamente ".env" — Docker Compose solo lee
# variables de un archivo con ese nombre (tanto para armar docker-compose.yml
# como para inyectarlas al contenedor "web"). Un archivo ".env.production" es
# ignorado silenciosamente y la app no arrancará.
cp .env.production.example .env
nano .env
```

### 2. Configura `.env`:
- Asigna contraseñas seguras a `POSTGRES_PASSWORD`, `SESSION_SECRET`, `DATABASE_ENCRYPTION_KEY` y `ADMIN_PASSWORD` (usa `openssl rand -base64 24` / `openssl rand -hex 16` según el caso — nunca dejes los valores de ejemplo).
- Configura `DOMAIN` con tu dominio real (Caddy lo usa para emitir el certificado HTTPS).
- No hay acceso de demostración que desactivar: se eliminó del sistema.

### 3. Levantar la Aplicación:
```bash
docker compose up -d --build
```
Esto levanta la base de datos, aplica las migraciones pendientes automáticamente
(servicio `migrate`, corre una sola vez antes de que arranque `web`), inicia un
worker que procesa el outbox transaccional en segundo plano (`outbox-worker`) y
finalmente arranca `web` y `caddy`. Ya no es necesario correr `db:migrate` a mano.

### 4. Preparar la Base de Datos para Producción:
```bash
docker compose run --rm migrate pnpm db:bootstrap
```
Este paso sigue siendo manual y a propósito. Corre en el contenedor `migrate`, que trae
todas las herramientas de base de datos, y en una base nueva hace, en orden: las
migraciones, los catálogos oficiales con la cuenta de Administrador Maestro (lo mismo
que `pnpm db:clean`, con `ADMIN_EMAIL` y `ADMIN_PASSWORD` del `.env`) y la cartografía
oficial del INE. Sobre una base que ya tiene usuarios solo migra y no borra nada. Los
detalles están en `docs/deployment-hostinger.md`.

Tu CRM estará en línea con HTTPS seguro configurado automáticamente.

---

## Respaldos y Restauración

`docker compose up -d` levanta también el servicio `backup`, que vuelca la base
una vez al día a un `pg_dump` comprimido en el volumen `tonala_os_backups` y poda
los que superan la retención.

| Variable | Por defecto | Qué controla |
|---|---|---|
| `BACKUP_INTERVAL_SECONDS` | `86400` | Cada cuánto se hace un volcado |
| `BACKUP_RETENTION_DAYS` | `14` | Cuántos días se conservan |

Listar lo que hay respaldado:

```bash
docker compose exec backup ls -lh /backups
```

`restore.sh` **solo restaura en una base vacía**, y la crea si no existe. Nunca
sobrescribe nada: si la base destino tiene tablas, se niega. Es a propósito.
`pg_dump --clean` borra únicamente lo que trae el volcado. Restaurar un respaldo
viejo encima de la base viva deja en pie las tablas de las migraciones
posteriores mientras el registro de migraciones vuelve atrás, y la siguiente
migración se rompe.

**Ensayar la restauración** en una base desechable. Hazlo antes de necesitarla,
no el día que falle el disco:

```bash
docker compose run --rm --entrypoint sh -e RESTORE_TARGET_DB=restore_test backup /usr/local/bin/restore.sh /backups/tonala_os-<TIMESTAMP>.sql.gz
```

El script verifica el gzip y **rechaza un volcado incompleto** (uno que no termina
con la línea de cierre de `pg_dump`) antes de crear nada. Luego restaura e imprime
los conteos de `contacts`, `user_profiles`, `colonies` y `electoral_sections`
para que compares. Si algo falla a la mitad, lo dice y pide borrar la base a medias.
`--entrypoint sh` es obligatorio: sin él, `compose run` arranca el bucle de
respaldo y se queda colgado.

Borra la base de ensayo al terminar:

```bash
docker compose exec db psql -U tonala -d postgres -c "DROP DATABASE restore_test;"
```

**Restaurar de verdad**: se restaura en una base nueva y se cambian los nombres.
La base dañada se conserva como `tonala_os_antes` hasta que decidas borrarla.

1. Detén todo lo que se conecta a la base (cambiar de nombre una base con
   sesiones abiertas falla):

   ```bash
   docker compose stop web outbox-worker whatsapp-worker backup
   ```

2. Restaura en una base nueva:

   ```bash
   docker compose run --rm --entrypoint sh -e RESTORE_TARGET_DB=tonala_os_restaurada backup /usr/local/bin/restore.sh /backups/tonala_os-<TIMESTAMP>.sql.gz
   ```

3. Cambia los nombres. Van en una sola transacción (`-1`): si el segundo cambio
   falla, el primero se deshace y nada queda a medias.

   ```bash
   docker compose exec db psql -U tonala -d postgres -1 -v ON_ERROR_STOP=1 -c "ALTER DATABASE tonala_os RENAME TO tonala_os_antes;" -c "ALTER DATABASE tonala_os_restaurada RENAME TO tonala_os;"
   ```

4. Un respaldo anterior al último despliegue trae el esquema de entonces. Aplica
   las migraciones que le falten:

   ```bash
   docker compose run --rm migrate
   ```

5. Arranca de nuevo:

   ```bash
   docker compose start web outbox-worker whatsapp-worker backup
   ```

`/api/health` debe responder `"status":"ok"`. Si faltara alguna migración
respondería 503, y el registro de `web` lo dice al arrancar (`[arranque] ESQUEMA
DESACTUALIZADO`). Cuando estés seguro, borra `tonala_os_antes`.

En un **servidor nuevo** (se perdió el VPS), levanta solo la base con
`docker compose up -d db`. Restaura sin `RESTORE_TARGET_DB`: la base que crea
Postgres al iniciar está vacía. Después, `docker compose up -d` aplica las
migraciones y arranca el resto.

Qué garantiza el servicio `backup`:

- Un archivo `tonala_os-*.sql.gz` **siempre está completo**: solo se guarda si
  `pg_dump` terminó bien y el volcado trae su línea de cierre. Si falla —la base
  caída, sin disco—, el registro dice `[backup] FALLÓ` y no se guarda nada.
- **Solo se poda tras un volcado bueno.** Si los respaldos empiezan a fallar, los
  anteriores se conservan todos hasta que alguien lo arregle. Revisa el registro
  de vez en cuando: `docker compose logs --tail 20 backup`.

> **Importante: un respaldo sin la llave de cifrado no sirve.** Nombres, teléfonos,
> correos, domicilios, colonias, municipio y notas de los ciudadanos se guardan
> cifrados con `DATABASE_ENCRYPTION_KEY`, y así salen en el volcado. Guarda esa
> llave **fuera del servidor y separada de los respaldos** (en un gestor de
> contraseñas, por ejemplo): si se pierde el VPS y con él el `.env`, los respaldos
> se restauran pero esos campos quedan ilegibles. Y si algún día rotas la llave,
> conserva también la anterior: los respaldos hechos antes de la rotación la siguen
> necesitando.

> **Pendiente: falta la copia fuera del servidor.** Estos respaldos viven en un volumen
> del mismo VPS: sirven ante un borrado accidental de datos, no ante la pérdida
> del disco o del servidor. Hay que elegir un destino (otro servidor, S3, Backblaze
> B2, Google Drive…) y replicar ahí `/backups` y el volumen de adjuntos. Nunca
> guardes la llave de cifrado en ese mismo destino: quien obtuviera las dos cosas
> leería el padrón completo.

### Archivos adjuntos

Las fotos y videos de incidencias se guardan en el volumen `tonala_os_uploads`.
No están cubiertos por `pg_dump` — respáldalos aparte:

```bash
docker run --rm -v tonala_os_uploads:/data -v "$PWD":/out alpine tar czf /out/uploads.tar.gz -C /data .
```

---

## Scripts Disponibles en el Proyecto

| Comando | Descripción |
| :--- | :--- |
| `pnpm web:dev` | Inicia el servidor Next.js en modo desarrollo con Hot-Reload. |
| `pnpm whatsapp:worker` | Inicia el worker de WhatsApp (QR temporal Baileys o Meta Cloud API), cola saliente y alertas/cumpleaños. |
| `pnpm build` | Compila la aplicación completa para producción y optimiza rutas. |
| `pnpm typecheck` | Valida todos los tipos TypeScript del monorepo sin compilar. |
| `pnpm db:start` | Levanta PostgreSQL en Docker en el puerto local configurado. |
| `pnpm db:stop` | Detiene el contenedor de base de datos local. |
| `pnpm db:migrate` | Ejecuta las migraciones SQL pendientes con Drizzle ORM. |
| `pnpm db:seed` | Carga datos y usuarios de prueba para desarrollo (contraseña aleatoria, se imprime). |
| `pnpm db:clean` | **Limpia la base de datos para producción** (deja solo catálogos y admin maestro). |
| `pnpm db:reset` | Borra la base de datos local por completo y la reinicia desde cero. |
| `pnpm exec tsx scripts/qa-suite.ts` | Ejecuta la suite de 16 pruebas automatizadas E2E de calidad. |

---

## Arquitectura y Seguridad

- **Cifrado de Contraseñas:** Hashes resistentes con `argon2id` (configuración recomendada por OWASP).
- **Gestión de Sesiones:** Cookies HTTP-Only firmadas y selladas mediante `iron-session` (AES-256-GCM).
- **Patrón Outbox Transaccional:** Todas las operaciones de creación de contactos y visitas territoriales quedan registradas con consistencia atómica para garantizar que no se pierdan datos en fallas de red.
- **Control de Acceso Basado en Roles (RBAC):** Middleware y Server Actions protegidos por perfiles estrictos (`admin`, `territorial_coordinator`, `capturist`, `brigadista`, `auditor`, `direction`).

---

## Licencia
Propiedad de **Tonalá OS / CRM Territorial**. Todos los derechos reservados.
