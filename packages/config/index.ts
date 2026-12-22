import { z } from "zod";

/**
 * Entero opcional con valor por omisión. Una variable vacía cuenta como ausente: `.default()` de
 * zod solo actúa ante `undefined`, y `DATABASE_POOL_MAX=` en un `.env` —o `${VAR}` sin valor en
 * docker-compose— llegaría como cadena vacía, `coerce` la volvería 0 y la aplicación no
 * arrancaría por una variable que nadie quiso fijar.
 */
function enteroOpcional(minimo: number, maximo: number, porOmision: number) {
  return z.preprocess(
    (valor) => (typeof valor === "string" && valor.trim() === "" ? undefined : valor),
    z.coerce.number().int().min(minimo).max(maximo).default(porOmision)
  );
}

function textoOpcional(porOmision: string) {
  return z.preprocess(
    (valor) => (typeof valor === "string" && valor.trim() === "" ? undefined : valor),
    z.string().trim().min(1).default(porOmision)
  );
}

function textoNullable() {
  return z.preprocess(
    (valor) => (typeof valor === "string" && valor.trim() === "" ? undefined : valor),
    z.string().trim().min(1).optional()
  );
}

const privateEnvSchema = z.object({
  DATABASE_URL: z.string().url(),
  POSTGRES_HOST: z.string().min(1),
  POSTGRES_PORT: z.coerce.number().int().positive(),
  POSTGRES_DB: z.string().min(1),
  POSTGRES_USER: z.string().min(1),
  POSTGRES_PASSWORD: z.string().min(1),
  DATABASE_ENCRYPTION_KEY: z.string().min(32).describe("Llave maestra AES-256 para cifrar PII en la base de datos"),
  // Pool de la aplicación web. Opcionales: sin ellos rigen los valores de abajo, que son los que
  // se usaban antes de poder configurarlos (el máximo de 10 y la espera de 5 s por conexión) más
  // los límites nuevos. Se validan aquí para que un valor mal escrito falle al arrancar y no
  // se convierta en silencio en `NaN` —que `pg` interpreta como "sin límite"—.
  DATABASE_POOL_MAX: enteroOpcional(1, 100, 10),
  DATABASE_CONNECTION_TIMEOUT_MS: enteroOpcional(500, 60_000, 5_000),
  DATABASE_STATEMENT_TIMEOUT_MS: enteroOpcional(1_000, 600_000, 30_000),
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: enteroOpcional(1_000, 600_000, 60_000),
  // WhatsApp automatizado (opcionales: sin configurar, la app y CI siguen arrancando normal).
  WHATSAPP_PROVIDER: z.preprocess(
    (valor) => (typeof valor === "string" && valor.trim() === "" ? undefined : valor),
    z.enum(["baileys", "meta", "mock"]).default("baileys")
  ),
  WHATSAPP_AUTH_DIR: textoOpcional(".whatsapp-auth"),
  WHATSAPP_DAILY_LIMIT: enteroOpcional(10, 50_000, 150),
  WHATSAPP_META_ACCESS_TOKEN: textoNullable(),
  WHATSAPP_META_APP_SECRET: textoNullable(),
  WHATSAPP_META_VERIFY_TOKEN: textoNullable(),
  WHATSAPP_META_PHONE_NUMBER_ID: textoNullable(),
  GEMINI_API_KEY: textoNullable(),
  GEMINI_MODEL: textoOpcional("gemini-4-hydrogen"),
  AI_DAILY_MAX_CALLS: enteroOpcional(50, 100_000, 3_000)
});

const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_NAME: z.string().min(1).default("Jalisco OS"),
  NEXT_PUBLIC_APP_ENV: z.enum(["local", "test", "staging", "production"]).default("local")
});

export type PrivateEnv = z.infer<typeof privateEnvSchema>;
export type PublicEnv = z.infer<typeof publicEnvSchema>;

export type AppEnv = {
  readonly private: PrivateEnv;
  readonly public: PublicEnv;
};

export function loadAppEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const privateResult = privateEnvSchema.safeParse(source);
  const publicResult = publicEnvSchema.safeParse(source);

  if (!privateResult.success || !publicResult.success) {
    const errors = [
      ...(!privateResult.success ? privateResult.error.issues : []),
      ...(!publicResult.success ? publicResult.error.issues : [])
    ]
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");

    throw new Error(`Invalid environment configuration: ${errors}`);
  }

  return {
    private: privateResult.data,
    public: publicResult.data
  };
}

export function loadPublicEnv(source: NodeJS.ProcessEnv = process.env): PublicEnv {
  return publicEnvSchema.parse(source);
}

/**
 * ¿Sigue este secreto con el texto de una plantilla (`.env.example`, `.env.production.example`)?
 *
 * Las plantillas pasan la regla de «32 caracteres o más», así que copiarlas sin cambiar nada
 * arrancaba el sistema con un SESSION_SECRET o una llave de cifrado que están en git: con ellos
 * cualquiera fabrica una sesión de maestro o descifra el padrón. «REEMPLAZA…» y la llave de
 * ejemplo se rechazan siempre; el «change-me» de desarrollo, solo cuando el entorno se declara
 * de producción (`NEXT_PUBLIC_APP_ENV=production`), para no romper el entorno local.
 *
 * Devuelve el motivo del rechazo, o `null` si el valor no es de ejemplo.
 */
export function motivoSiValorDeEjemplo(
  nombre: string,
  valor: string | null | undefined,
  source: NodeJS.ProcessEnv = process.env
): string | null {
  const v = valor?.trim();
  if (!v) return null;
  const dePlantilla = /REEMPLAZA/i.test(v) || v === "12345678901234567890123456789012";
  const deDesarrollo = /change-me/i.test(v) && source.NEXT_PUBLIC_APP_ENV === "production";
  if (!dePlantilla && !deDesarrollo) return null;
  return (
    `${nombre} sigue con el valor de ejemplo de la plantilla .env. ` +
    "Genera uno de verdad (`openssl rand -base64 32`) y ponlo en el .env antes de arrancar."
  );
}
