# Guía de Despliegue en Hostinger VPS (Docker)

Esta guía describe cómo desplegar Tonalá OS en un VPS de Hostinger utilizando Docker Compose y Caddy para proxy inverso automático con HTTPS.

## Requisitos Previos

1. Un VPS de Hostinger con Ubuntu 22.04 (o similar).
2. Un dominio apuntando a la IP pública del VPS (A record).
3. Docker y Docker Compose instalados en el servidor.

## Pasos de Instalación

1. **Clonar el Repositorio**
   ```bash
   git clone <url-del-repositorio> tonala-os
   cd tonala-os
   ```

2. **Configurar Variables de Entorno**
   ```bash
   cp .env.production.example .env
   # Cambia CADA valor que diga REEMPLAZA:
   #   SESSION_SECRET            -> openssl rand -base64 32
   #   DATABASE_ENCRYPTION_KEY   -> openssl rand -hex 16   (guárdala aparte: sin ella el padrón no se descifra)
   #   POSTGRES_PASSWORD y ADMIN_PASSWORD -> contraseñas largas y distintas
   ```
   El sistema **no arranca** si alguno se queda con el valor de ejemplo (`REEMPLAZA…` o `change-me`).
   Configura también `DOMAIN=tudominio.com` (para que Caddy genere los certificados). La primera vez prepara la
   base con `docker compose run --rm migrate pnpm db:bootstrap`. Para actualizar después, usa
   `python scripts/deploy-live-update.py`.

3. **Levantar los Servicios**
   ```bash
   docker compose up -d --build
   ```

## Arquitectura del Despliegue

- **db**: PostgreSQL 16 (atado a `127.0.0.1:54329` para no exponerse a internet).
- **migrate**: aplica migraciones pendientes (`0000`..`0032`) y recalcula huellas de teléfono antes de arrancar los demás servicios.
- **outbox-worker**: procesa en segundo plano el outbox transaccional.
- **whatsapp-worker**: mantiene la conexión de WhatsApp, despacha la cola saliente con ritmo anti-bloqueo y ejecuta las reglas programadas (cumpleaños, fechas conmemorativas, agenda y stock bajo). Persiste la sesión QR en el volumen `tonala_os_whatsapp_auth`.
- **web**: Next.js Standalone, que incluye la API y el cliente web en un solo contenedor, construido vía un multistage `Dockerfile`.
- **backup**: vuelca `pg_dump` comprimido a diario en `tonala_os_backups`.
- **caddy**: Caddy Server actúa como proxy inverso en el puerto 80/443. Si el dominio está configurado correctamente en la variable `$DOMAIN`, solicitará los certificados de Let's Encrypt automáticamente.

## WhatsApp automatizado (modo QR temporal hasta nuevo aviso)

- Por omisión `WHATSAPP_PROVIDER=baileys` usa vinculación gratuita por código QR como **solución temporal** hasta migrar a Meta WhatsApp Cloud API. Al desplegar, `whatsapp-worker` espera en estado `disconnected` hasta que el administrador maestro pulse **«Conectar WhatsApp»** en `/whatsapp` → «Conexión QR y pruebas» (si ya había sesión guardada en `tonala_os_whatsapp_auth`, reconecta automáticamente).
- **IA opcional:** agrega `GEMINI_API_KEY` en `.env` para interpretar lenguaje natural, notas de voz y fotos con `gemini-4-hydrogen`. Sin ella funcionan todos los comandos y reglas locales sin costo.
- **Migración futura a Meta:** cambia `WHATSAPP_PROVIDER=meta` y agrega las 4 variables `WHATSAPP_META_*` en `.env`; el paso a paso completo vive en [`docs/WHATSAPP_AUTOMATIZADO.md`](WHATSAPP_AUTOMATIZADO.md).

## Monitoreo

- Logs del servidor web: `docker compose logs -f web`
- Logs del worker de WhatsApp: `docker compose logs -f whatsapp-worker`
- Logs de Caddy (para verificar SSL): `docker compose logs -f caddy`
- Endpoint de Healthcheck: `https://tudominio.com/api/health`

## Base de datos: primera vez

`docker compose up` aplica las migraciones solo (servicio `migrate`), y eso **no basta para una
base nueva**: las migraciones crean las tablas pero no insertan ninguna fila, así que quedan cero
roles y nadie puede ni registrarse. La primera vez hay que correr el arranque completo:

```bash
docker compose run --rm -e ADMIN_EMAIL="tu@correo" -e ADMIN_PASSWORD="la-que-elijas" migrate pnpm db:bootstrap
```

Eso deja: los 5 roles, el catálogo de colonias, los 3,787 contornos oficiales del INE y la cuenta
de administración. Si además quieres las prioridades y votos por sección, copia el atlas de la
campaña al servidor y móntalo:

```bash
docker compose run --rm -v "$PWD/atlas-distrito-10.json:/app/scripts/local/atlas-distrito-10.json:ro" migrate pnpm db:load-atlas
```

Sobre una base que ya está en uso, `db:bootstrap` se detiene después de migrar y no borra nada,
así que es seguro repetirlo en cada despliegue.

### Si el mapa muestra cuadrados sobre las secciones reales

```bash
docker compose run --rm migrate pnpm db:restore-geo
docker compose run --rm -e CONFIRMAR_LIMPIEZA=si migrate pnpm db:clean-sections
```
