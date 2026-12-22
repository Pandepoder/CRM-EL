# WhatsApp automatizado en Jalisco OS

> **ESTADO ACTUAL (TEMPORAL HASTA NUEVO AVISO):**  
> La conexión activa por omisión usa **Baileys (vinculación gratuita por código QR)** como
> solución **temporal de arranque rápido** hasta nuevo aviso.  
> Toda la arquitectura —base de datos (`0032`), permisos, privacidad, intérprete de IA/reglas,
> cola saliente, alertas, cumpleaños, campañas y webhook firmado (`/api/webhooks/whatsapp`)— está
> **desacoplada del proveedor** y preparada para migrar a **Meta WhatsApp Cloud API** cambiando
> únicamente `WHATSAPP_PROVIDER=meta` y 4 variables en `.env`, sin perder conversaciones, reglas
> ni historial.

---

## 1. Por qué Baileys es temporal y cómo cuidarlo mientras se usa

Baileys se conecta como «Dispositivo vinculado» de WhatsApp (igual que WhatsApp Web). Permite
operar sin costo de mensajería y sin esperar la verificación empresarial de Meta, pero **no es una
API oficial**. Para operar sin bloqueos mientras permanezca activo:

1. **Usa un número dedicado de campaña**, nunca el teléfono personal de un coordinador o candidato.
2. **Respeta el tope diario anti-bloqueo** (`WHATSAPP_DAILY_LIMIT=150` por omisión; ajustable en
   `/whatsapp → Conexión QR y pruebas`, solo el maestro). El tope solo cuenta y frena lo que el sistema manda
   por su cuenta (avisos al equipo, agenda, cumpleaños y campañas). Las respuestas del bot a quien le escribe y
   las emergencias siempre salen y no gastan el cupo. Lo masivo (cumpleaños y campañas) nunca sale de 21:00 a
   08:00: una campaña aprobada de noche queda programada para las 8 de la mañana. Si el worker se reinicia a
   mitad de un envío, al volver devuelve a la cola lo que quedó a medias.
3. **No hagas envíos masivos en frío** a personas que nunca han escrito o aceptado contacto.
   El worker aplica ritmo humano aleatorio (**6 a 14 segundos** entre mensajes masivos) y respeta
   estrictamente `BAJA` / `STOP` / `CANCELAR`.
4. **Conserva encendido el teléfono de la línea** al menos una vez cada 14 días (regla propia de
   WhatsApp para dispositivos vinculados). La sesión vive en el volumen de Docker
   `tonala_os_whatsapp_auth` (en local, `.whatsapp-auth/`, ignorado por Git) y reconecta sola tras
   reinicios del servidor.
5. **No abras otro WhatsApp Web ni corras dos workers** apuntando al mismo número al mismo tiempo.

---

## 2. Qué hace el módulo

### Carril 1 · Equipo vinculado (administración, dirección, líderes, capturistas, brigadistas)
Cada persona vincula su propio WhatsApp una sola vez desde **`/perfil` → Seguridad → «Mi WhatsApp y alertas»**
generando un código de 6 dígitos y enviando `VINCULAR 123456` al número oficial. Cada código vence en
10 minutos y generar uno nuevo anula el anterior; cada número tiene **5 intentos por hora** (lo que pasa
de ahí queda en `audit_logs` como `whatsapp.link_attempt_blocked`).

Una vez vinculado, cada mensaje se ejecuta **bajo el mismo rol, municipio y alcance (`UserNetworkScope`)**
que esa persona tiene en la web:

- **Registrar ciudadanos y apoyos (`contacts` + `contact_utilities`):**  
  Ejemplo: `Alta María Pérez López, tel 3312345678, calle Hidalgo 45, col. Centro, Tonalá, cumple 14 de mayo, quiere un tinaco`.  
  El bot resume lo entendido y pide confirmación (`SI`, `NO`, `👍`, `❌`) antes de escribir. Si el
  teléfono ya existe, avisa en lugar de duplicar (salvo indicación explícita). Los apoyos pasan por
  `registrarUtilidadDeContacto`: quien no tiene `ContactsCreate` (el brigadista) recibe «Solo consulta».
- **Registrar prospectos rápidos (`rapid_activity_prospects`):**  
  Ejemplo: `Prospecto Don Carlos, líder de colonia El Rosario, interesado en reunión`. Un alta que dicta un
  brigadista entra como prospecto **sin teléfono, correo ni calle** (esas columnas no van cifradas): solo
  nombre, colonia y municipio; su líder completa los datos al registrarlo como ciudadano.
- **Reportar incidencias en campo (`event_reports`):**  
  Texto, foto o pin GPS (ubica la sección electoral automáticamente con Turf.js). **Sin ubicación no se
  registra:** el bot la pide (📎 → Ubicación) antes de confirmar, nunca pone un punto inventado. El
  municipio sale de la sección, no del que se escriba. Si reporta un capturista o brigadista, entra como
  aviso «por aceptar» respetando la regla de mando.
- **Registrar peticiones de Escucha Social (`social_listening`):**  
  Ejemplo: `Petición de vecina en col. Jalisco: pide luminaria en la esquina`. El título y la descripción
  se guardan sin teléfonos, correos ni domicilio (`quitarDatosDeContacto`), y el municipio es el de quien la
  anota, como en la pantalla.
- **Consultar agenda y crear cuentas de equipo:**  
  `/agenda` o «¿qué tengo hoy?»; administración puede crear cuentas. Aprobar o rechazar solicitudes
  (`APROBAR <id>`, `RECHAZAR <id>`) sigue la misma regla que la web: el maestro; la administración, sobre
  su municipio o los equipos que gobierna; el líder, sobre su propio equipo. Quien solo compartió su
  enlace de invitación no decide, y el aviso de una solicitud nueva le llega a los líderes del equipo. **Nunca se envían contraseñas por WhatsApp:** la persona
  recibe un enlace temporal de un solo uso hacia `/activar-cuenta?token=...` (vigente 24 h) donde
  elige su propia contraseña.

### Carril 2 · Ciudadanos / público general
- **Auto-registro con enlace (`REGISTRO-<slug>`):** captura datos con el mismo principio **sin oráculo**
  del formulario público (nunca revela si un teléfono ya existía en el padrón).
- **Solicitud para unirse a brigada (`UNIRME-<slug>`):** pide nombre completo y correo en un mensaje; quita
  «mi nombre es», «gracias», «saludos», el celular y los emojis, y antes de crear la cuenta pregunta «¿Tu nombre es
  *X*? SI/NO» (con NO se corrige solo el nombre). Luego crea la solicitud pendiente y avisa a quien lidera esa
  estructura.
- **Reportar una incidencia o petición:** conversación guiada sencilla.
- **Darse de baja (`BAJA`, `STOP`, `CANCELAR`, `NO MÁS MENSAJES`, o pedirlo con otras palabras que la IA
  entienda como baja):** la baja es **del teléfono**: quedan de baja todas las fichas con ese número (la familia
  que comparte celular), cada una con su renglón `whatsapp.opt_out` en la auditoría; se cancela lo que ya estaba en
  la cola y el worker lo vuelve a revisar antes de mandar. Una ficha que se registre después con ese mismo número
  tampoco recibe nada, ni siquiera un mensaje a mano (la ficha dice «dio de baja»). «Cancelar» con un registro o
  reporte a medias solo cancela ese borrador.
- **Volver a aceptar:** quien se vuelve a registrar con el QR desde ese celular quita la baja de las fichas del
  teléfono (renglón `whatsapp.opt_in` por ficha); el permiso «ya aceptó mensajes» solo vuelve a la ficha que se
  registró y a las que ya lo habían dado antes.
- **Ficha dada de baja del padrón:** deja de recibir lo que tenía en la cola (se cancela con su motivo) y no vuelve
  al reanudar una campaña.
- **Vecino que no es del equipo:** su reporte o petición queda en la bandeja de WhatsApp (no se crea una incidencia)
  y el bot se lo dice así, sin prometer que «un coordinador ya lo tiene». Si reporta una emergencia o pide hablar
  con alguien, se avisa al maestro y a la administración de su municipio (preferencias `emergencias` y
  `mensajesUrgentes`) con el enlace a la conversación, y a la emergencia se le recuerda el 911.
- **Campañas:** una campaña con municipio nunca sale de él, aunque la apruebe el maestro. Reanudar una campaña
  pausada vuelve a poner en la cola lo que se canceló al pausar (no lo que canceló una baja). Ver «Mensajes que
  arma la administración», abajo.

### Intérprete híbrido: reglas locales + Gemini multimodal
- **Sin `GEMINI_API_KEY` (0 pesos):** funcionan de inmediato todos los comandos (`/ayuda`, `/agenda`,
  `VINCULAR`, `BAJA`, `SI`/`NO`, `APROBAR`/`RECHAZAR`) y el analizador determinista local en español
  (`whatsapp-dominio.ts`), incluyendo extracción de teléfonos mexicanos, calle, colonia, municipio,
  sección, cumpleaños y apoyos/utilidades.
- **Con `GEMINI_API_KEY` (`gemini-4-hydrogen` por omisión):** interpreta mensajes en lenguaje
  natural libre, **notas de voz (audios)** y **fotos** con esquema JSON estricto, `store: false` y
  tope diario de llamadas (`AI_DAILY_MAX_CALLS`). Si Gemini falla o no hay llave, cae
  automáticamente a las reglas locales sin interrumpir el servicio.

### Alertas en tiempo real, cumpleaños y fechas conmemorativas
Todas corren en hora de Jalisco (`America/Mexico_City`). Una regla solo se programa **de 8 a 20 h** y lo
masivo nunca sale de 21:00 a 08:00 (excepto emergencias, prioridad 1); `whatsapp_dispatch_log` evita mandar dos
veces la misma felicitación el mismo día o año. El cumpleaños es **solo para ciudadanos del padrón** (no para la
gente del equipo):

- **En tiempo real:** nueva incidencia (prioridad alta/emergencia) y nueva solicitud `UNIRME` para
  entrar a brigada.
- **Reglas automáticas pre-cargadas** (se activan, pausan y **editan** —texto y hora, y en las fechas también
  nombre, día y mes— en `/whatsapp → Cumpleaños y alertas`):
  - **Cumpleaños** diario (09:00; quienes nacieron el 29 de febrero se felicitan el 28 en años no bisiestos).
  - **Día de las Madres** (10 de mayo, 09:00).
  - **Navidad** (24 de diciembre, 10:00).
  - **Año Nuevo** (1 de enero, 10:00).
  - **Agenda matutina del equipo** (08:00).
  - **Aviso de artículos por agotarse en Logística** (09:00).
  - Además la administración puede agregar cualquier otra fecha fija (Día del Padre, 15 de septiembre, etc.)
    o lanzar campañas manuales desde `/whatsapp → Conmemorativos y campañas`.

### Mensajes que arma la administración (campañas y reglas)
- **Quién crea qué:** el maestro, todo (estatal o de un municipio). La administración municipal crea y edita
  felicitaciones (cumpleaños y fechas) **de su municipio**; ve las estatales pero no las cambia. Los avisos al
  equipo (agenda y Logística) solo los maneja el maestro, también los que quedaron de antes con municipio. Quien
  administra **sin municipio** no crea campañas ni reglas (saldrían a todo el estado): la pantalla no le ofrece el
  alta. «Incidencias +7 días» todavía no existe.
- **Marcadores:** los datos de la persona van entre dos llaves y se ponen con botones. Campañas, cumpleaños y
  fechas: `{{nombre}}`, `{{nombre_completo}}`, `{{municipio}}`, `{{colonia}}`. Agenda: `{{nombre}}`,
  `{{nombre_completo}}`, `{{resumen}}`, `{{enlace}}`. Logística: lo mismo más `{{municipio}}`. Mayúsculas y
  acentos no importan (`{{Nombre}}` vale); `{nombre}`, `{{nombre completo}}` o uno que no existe no se guardan
  (el error dice cuál y sugiere el correcto). Lo guardado antes con un marcador mal escrito no sale: aprobar
  responde 400 y el motor salta la regla, que la lista marca «Mensaje con un error».
- **Nombre y datos:** `{{nombre}}` es el nombre de pila de la ficha (o, si falta o es «Ma.», «Lic.», el que sale del
  nombre completo: «Ma. Guadalupe», «Ana»); al equipo, el nombre de pila de su cuenta. Colonias de relleno («Por
  identificar», «S/N», «Ninguno»…) y el municipio «General (estatal)» salen vacíos, y se limpia lo que deja el hueco.
- **Vista previa y confirmación:** el editor enseña cómo le llega a una persona de ejemplo (en Logística y agenda,
  con un resumen y enlace como los reales) y, si el mensaje usa colonia o municipio, cómo le llega a quien no los
  tiene. «Calcular destinatarios» dice a cuántos de verdad (tope de **5,000** por campaña), cuánto tarda al ritmo
  diario de la línea y a cuántos les falta la colonia o el municipio. «Aprobar y enviar» y «Cancelar campaña»
  piden confirmación.
- **Corregir:** una campaña se edita (nombre y texto) en borrador o pausada; en una pausada, lo que falta por salir
  se rearma con el texto nuevo. Aprobar la aparta en «enviando» antes de encolar, así nadie la corrige a medias.
  Solo se pausa lo que se está enviando y no se cancela lo que ya terminó (409).

---

## 3. Arquitectura y archivos clave

| Componente | Responsabilidad | Ubicación |
|---|---|---|
| Migración y esquema | 8 tablas `whatsapp_*` + columnas aditivas en `user_profiles`, `contacts`, `inbox_conversations`, `inbox_messages` | `db/migrations/0032_whatsapp_automatizado.sql`, `packages/shared/database/schema.ts` |
| Dominio puro y reglas locales | Normalización `52`/`521`, calendario Jalisco, horario de respeto, plantillas y NLP determinista | `apps/web/src/lib/whatsapp-dominio.ts` |
| Intérprete multimodal | SDK `@google/genai` (Interactions API, `gemini-4-hydrogen`, `store: false`, respaldo local) | `apps/web/src/lib/whatsapp-ia.ts` |
| Servicio de negocio | Cuentas, cola cifrada, códigos de 6 dígitos, tokens `/activar-cuenta`, conversaciones acotadas, campañas, reglas y alertas | `apps/web/src/lib/whatsapp-servicio.ts` |
| Orquestador del bot | Carril equipo vs ciudadano, confirmaciones, GPS→sección, escritura idempotente al CRM | `apps/web/src/lib/whatsapp-bot-servicio.ts` |
| Puente interno HMAC | Autentica las llamadas entre `whatsapp-worker` y `web` con secreto derivado de `DATABASE_ENCRYPTION_KEY` | `apps/web/src/lib/whatsapp-interno-auth.ts`, `apps/web/app/api/whatsapp/interno/*` |
| Webhook oficial Meta | Verificación `GET`, firma `X-Hub-Signature-256`, descarga de audio/imagen por Graph API y recibos `statuses` | `apps/web/app/api/webhooks/whatsapp/route.ts` |
| Worker permanente | Mantiene sesión Baileys (o despacha vía Meta/Mock), drena `whatsapp_outbound_queue` con `FOR UPDATE SKIP LOCKED` y dispara reglas cada 60 s | `scripts/whatsapp/worker.ts` (`pnpm whatsapp:worker`, contenedor `whatsapp-worker`) |
| Interfaz web | Panel `/whatsapp` (4 pestañas), tarjeta en `/perfil` (Seguridad), insignia en `/crm/contacts/[id]`, página pública `/activar-cuenta` | `apps/web/app/(shell)/whatsapp/*`, `apps/web/src/components/MiWhatsappPerfil.tsx`, `EstadoWhatsappCiudadano.tsx`, `apps/web/app/activar-cuenta/*` |

### Privacidad y seguridad
- Teléfonos, textos de mensajes nuevos, borradores de conversación y cola saliente se cifran en
  reposo (`encryptedText`, AES-256-GCM).
- Las búsquedas en `/whatsapp` viajan por `POST /api/whatsapp/conversaciones/consulta`, nunca en la URL.
- Los permisos respetan los 6 perfiles (`admin` maestro, admin municipal, dirección, líder, capturista,
  brigadista): un ID fuera de alcance siempre responde `404`, y las consultas del maestro quedan en
  `audit_logs` (`master.view`).
- Las credenciales locales de Baileys (`.whatsapp-auth/`) están en `.gitignore` y nunca se suben al repositorio.
- Direcciones LID de Baileys 7: cuando WhatsApp esconde el número (`remoteJid` «…@lid»), el worker toma el
  teléfono de `remoteJidAlt` o del mapa LID→teléfono de la sesión y responde por el mismo chat. Un mensaje sin
  teléfono legible se omite: nunca se usan los dígitos del LID como si fueran un teléfono.

---

## 4. Cómo operarlo hoy (modo temporal Baileys QR)

### En producción (Docker / Hostinger VPS)
1. Asegúrate de tener al menos `WHATSAPP_PROVIDER=baileys` (es el valor por omisión) y, opcionalmente,
   `GEMINI_API_KEY=<tu_llave>` en el `.env` del servidor.
2. Despliega normalmente (`docker compose up -d --build` o `scripts/deploy-live-update.py`).
   - El servicio `migrate` aplica `0032` y calcula `user_profiles.phone_hash`.
   - El servicio `whatsapp-worker` arranca en estado `disconnected` esperando tu orden (si ya había
     una sesión vinculada en el volumen `tonala_os_whatsapp_auth`, reconecta automáticamente).
3. Entra con la cuenta del **administrador maestro** a **`/whatsapp` → Conexión QR y pruebas** (la línea es una sola
   para todo el estado: la administración municipal no ve esta pestaña) y pulsa
   **«Conectar WhatsApp»**. Arriba, «Pasos para encender WhatsApp» dice en palabras sencillas qué está listo y
   qué falta (servicio encendido, línea conectada, IA opcional y cuántas personas del equipo ya ligaron su WhatsApp).
4. En el celular dedicado abre **WhatsApp → Dispositivos vinculados → Vincular un dispositivo** y
   escanea el QR que aparece en pantalla.
5. Para probar el bot sin mandar mensajes reales, usa el **Simulador** en esa misma pestaña. Lo que hace
   el simulador **se guarda de verdad**: solo acepta tu propio WhatsApp vinculado o un número que no sea de
   ninguna cuenta ni de ningún ciudadano, no vincula cuentas y cada mensaje queda en `audit_logs`
   (`whatsapp.simulation`) a tu nombre.

### En local (desarrollo)
1. Levanta la base y la app (`pnpm db:start`, `pnpm web:dev`).
2. En otra terminal corre `pnpm whatsapp:worker`.
3. Abre `http://localhost:3000/whatsapp` → **Conexión QR y pruebas**.

### Diagnóstico rápido en el VPS
```bash
docker compose ps whatsapp-worker
docker compose logs -f --tail 100 whatsapp-worker
```

---

## 5. Cómo migrar a Meta WhatsApp Cloud API (cuando se decida dejar el modo temporal)

**No hay que reescribir código, ni correr migraciones, ni perder conversaciones, reglas o cumpleaños.**

### Paso 1 · Preparación en Meta (1 sola vez)
1. En **Meta Business Suite** verifica tu negocio/organización y abre una app tipo *Business* en
   **Meta for Developers** agregando el producto **WhatsApp**.
2. Registra el número dedicado en **WhatsApp Cloud API** (un número que no esté activo en la app
   móvil de WhatsApp normal; si lo estaba, primero elimina esa cuenta en la app).
3. Crea un **System User** con permiso `whatsapp_business_messaging` y genera un token permanente.
4. Registra una tarjeta para pagos en Meta Business (las respuestas dentro de la ventana de 24 h
   cuando la persona escribe primero son **gratis**; solo se cobran plantillas iniciadas por el
   negocio: utilidad/alertas y marketing/conmemorativos).

### Paso 2 · Configurar `.env` en el servidor
Edita `/opt/crm-el/.env` cambiando únicamente estas variables:

```env
WHATSAPP_PROVIDER=meta
WHATSAPP_META_ACCESS_TOKEN=<token_permanente_system_user>
WHATSAPP_META_APP_SECRET=<app_secret_de_tu_app_meta>
WHATSAPP_META_VERIFY_TOKEN=<cadena_aleatoria_larga_que_tu_eliges>
WHATSAPP_META_PHONE_NUMBER_ID=<phone_number_id_de_meta>
```

Con Meta el tope diario puede subir (por ejemplo a 1000), pero se cambia en **`/whatsapp` → Conexión QR y
pruebas**: `WHATSAPP_DAILY_LIMIT` en `.env` solo cuenta la primera vez que se crea la cuenta.

### Paso 3 · Reiniciar y conectar el webhook
1. Reinicia los contenedores:
   ```bash
   docker compose up -d web whatsapp-worker
   ```
   Tanto `web` como `whatsapp-worker` sincronizan automáticamente `whatsapp_accounts.provider` de
   `baileys` a `meta` al detectar el cambio en `.env`.
2. En **Meta for Developers → WhatsApp → Configuración → Webhook**:
   - **URL de devolución de llamada:** `https://<tu-dominio>/api/webhooks/whatsapp`
   - **Token de verificación:** el mismo valor de `WHATSAPP_META_VERIFY_TOKEN`.
   - Suscríbete al campo **`messages`**.
3. Verifica en **`/whatsapp` → Conexión** que aparezca la insignia **«Meta oficial»** y envía un
   mensaje de prueba al número.

### Paso 4 · Limpieza opcional al retirar Baileys definitivamente
- Una vez operando estable en Meta, puedes desvincular el celular anterior y, cuando ya no se
  necesite el respaldo temporal, eliminar el volumen `tonala_os_whatsapp_auth` y las dependencias
  `@whiskeysockets/baileys` / `@hapi/boom` / `pino`.
- **Nunca borres** `whatsapp-worker`, las tablas `whatsapp_*` ni `/api/whatsapp/*`: en modo Meta,
  `whatsapp-worker` sigue siendo quien despacha la cola saliente (`whatsapp_outbound_queue`) y
  ejecuta las reglas programadas cada minuto (cumpleaños, fechas conmemorativas, agenda y stock).
