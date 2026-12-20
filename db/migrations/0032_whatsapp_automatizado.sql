-- Automatización de WhatsApp para Jalisco OS (CRM-EL):
-- - Identidad cifrada + huellas HMAC de teléfono para cuentas del equipo (`user_profiles`) y conversaciones.
-- - Opt-in / opt-out ciudadano y soporte de cumpleaños / conmemorativos.
-- - Cuentas de conexión WhatsApp (Baileys QR rápido hoy, listo para Meta Cloud API después).
-- - Cola saliente persistente con prioridad, reintentos e idempotencia (sin Redis).
-- - Sesiones conversacionales del bot con confirmación antes de guardar.
-- - Campañas segmentadas, reglas de alertas/conmemorativos, registro anti-duplicado y tokens de activación.
--
-- COMPATIBLE CON LA VERSIÓN ANTERIOR DE LA APLICACIÓN: solo sentencias aditivas e idempotentes
-- (`IF NOT EXISTS`) y reglas `CHECK ... NOT VALID` dentro de bloques `DO`. Escrita a mano.

-- 1. Cuentas de conexión WhatsApp (soporta 1 estatal o varias por municipio)
CREATE TABLE IF NOT EXISTS "whatsapp_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "label" text NOT NULL,
  "provider" text NOT NULL DEFAULT 'baileys',
  "status" text NOT NULL DEFAULT 'disconnected',
  "municipality_id" uuid REFERENCES "municipalities"("id"),
  "qr_text" text,
  "qr_updated_at" timestamptz,
  "connected_phone_encrypted" text,
  "connected_phone_hash" text,
  "daily_limit" integer NOT NULL DEFAULT 150,
  "command" text,
  "command_requested_at" timestamptz,
  "last_error" text,
  "last_heartbeat_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

-- 2. Huella de teléfono y preferencias de WhatsApp en el equipo (`user_profiles`)
ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "phone_hash" text;
ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "whatsapp_verified_phone_hash" text;
ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "whatsapp_verified_at" timestamptz;
ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "whatsapp_alert_prefs" jsonb;

CREATE INDEX IF NOT EXISTS "user_profiles_phone_hash_idx"
  ON "user_profiles" ("phone_hash")
  WHERE "phone_hash" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "user_profiles_wa_verified_hash_unique"
  ON "user_profiles" ("whatsapp_verified_phone_hash")
  WHERE "whatsapp_verified_phone_hash" IS NOT NULL;

-- 3. Opt-in / opt-out y última actividad entrante en ciudadanos (`contacts`)
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "whatsapp_opt_in" boolean NOT NULL DEFAULT false;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "whatsapp_opt_in_at" timestamptz;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "whatsapp_opt_in_source" text;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "whatsapp_opt_out_at" timestamptz;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "whatsapp_last_inbound_at" timestamptz;

CREATE INDEX IF NOT EXISTS "contacts_wa_birthday_idx"
  ON "contacts" ("birth_date")
  WHERE "status" = 'active' AND "birth_date" IS NOT NULL AND "whatsapp_opt_out_at" IS NULL;

-- 4. Columnas aditivas y cifradas sobre la bandeja existente (`inbox_conversations`, `inbox_messages`)
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "account_id" uuid REFERENCES "whatsapp_accounts"("id");
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "municipality_id" uuid REFERENCES "municipalities"("id");
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "user_profile_id" uuid REFERENCES "user_profiles"("id");
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "phone_encrypted" text;
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "phone_hash" text;
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "ai_paused" boolean NOT NULL DEFAULT false;
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "ai_paused_until" timestamptz;
ALTER TABLE "inbox_conversations" ADD COLUMN IF NOT EXISTS "unread_count" integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "inbox_conversations_phone_hash_idx"
  ON "inbox_conversations" ("phone_hash")
  WHERE "phone_hash" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "inbox_conversations_user_profile_idx"
  ON "inbox_conversations" ("user_profile_id")
  WHERE "user_profile_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "inbox_conversations_municipality_idx"
  ON "inbox_conversations" ("municipality_id")
  WHERE "municipality_id" IS NOT NULL;

ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "content_encrypted" text;
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "provider_message_id" text;
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "message_type" text NOT NULL DEFAULT 'text';
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "media_file_name" text;
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "ai_intent" text;
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "ai_confidence" double precision;
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "ai_extracted_encrypted" text;
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "delivery_status" text;
ALTER TABLE "inbox_messages" ADD COLUMN IF NOT EXISTS "error_code" text;

CREATE UNIQUE INDEX IF NOT EXISTS "inbox_messages_provider_msg_unique"
  ON "inbox_messages" ("provider_message_id")
  WHERE "provider_message_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "inbox_messages_created_at_idx"
  ON "inbox_messages" ("conversation_id", "created_at");

-- 5. Códigos de vinculación de 1 uso (/perfil -> WhatsApp)
CREATE TABLE IF NOT EXISTS "whatsapp_link_codes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "user_profiles"("id"),
  "code_hash" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "used_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_link_codes_hash_unique" ON "whatsapp_link_codes" ("code_hash");
CREATE INDEX IF NOT EXISTS "whatsapp_link_codes_user_idx" ON "whatsapp_link_codes" ("user_id");

-- 6. Enlaces de activación de cuenta (1 solo uso, sin contraseñas en WhatsApp)
CREATE TABLE IF NOT EXISTS "account_activation_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "user_profiles"("id"),
  "token_hash" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "used_at" timestamptz,
  "created_by_user_id" uuid REFERENCES "user_profiles"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "account_activation_tokens_hash_unique" ON "account_activation_tokens" ("token_hash");
CREATE INDEX IF NOT EXISTS "account_activation_tokens_user_idx" ON "account_activation_tokens" ("user_id");

-- 7. Sesiones conversacionales del bot (borradores pendientes de confirmación SI/NO)
CREATE TABLE IF NOT EXISTS "whatsapp_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "inbox_conversations"("id"),
  "actor_user_id" uuid REFERENCES "user_profiles"("id"),
  "flow_type" text NOT NULL,
  "step" text NOT NULL DEFAULT 'confirmar',
  "draft_encrypted" text NOT NULL,
  "client_request_id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_sessions_conversation_unique" ON "whatsapp_sessions" ("conversation_id");

-- 8. Campañas segmentadas y mensajes conmemorativos
CREATE TABLE IF NOT EXISTS "whatsapp_campaigns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'difusion',
  "municipality_id" uuid REFERENCES "municipalities"("id"),
  "message_template" text NOT NULL,
  "segment_filters" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" text NOT NULL DEFAULT 'borrador',
  "total_targeted" integer NOT NULL DEFAULT 0,
  "total_sent" integer NOT NULL DEFAULT 0,
  "total_failed" integer NOT NULL DEFAULT 0,
  "scheduled_for" timestamptz,
  "created_by_user_id" uuid NOT NULL REFERENCES "user_profiles"("id"),
  "approved_by_user_id" uuid REFERENCES "user_profiles"("id"),
  "approved_at" timestamptz,
  "client_request_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_campaigns_client_request_unique"
  ON "whatsapp_campaigns" ("client_request_id")
  WHERE "client_request_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "whatsapp_campaigns_status_sched_idx" ON "whatsapp_campaigns" ("status", "scheduled_for");
CREATE INDEX IF NOT EXISTS "whatsapp_campaigns_municipality_idx" ON "whatsapp_campaigns" ("municipality_id");

-- 9. Reglas automáticas (cumpleaños, fechas conmemorativas, agenda diaria, alertas operativas)
CREATE TABLE IF NOT EXISTS "whatsapp_automation_rules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "kind" text NOT NULL,
  "name" text NOT NULL,
  "municipality_id" uuid REFERENCES "municipalities"("id"),
  "message_template" text NOT NULL,
  "month" smallint,
  "day" smallint,
  "send_hour" smallint NOT NULL DEFAULT 9,
  "segment_filters" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "enabled" boolean NOT NULL DEFAULT false,
  "created_by_user_id" uuid REFERENCES "user_profiles"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "whatsapp_automation_rules_kind_enabled_idx" ON "whatsapp_automation_rules" ("kind", "enabled");

-- 10. Cola saliente persistente con prioridad, reintentos y tope anti-baneo
CREATE TABLE IF NOT EXISTS "whatsapp_outbound_queue" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid REFERENCES "whatsapp_accounts"("id"),
  "conversation_id" uuid REFERENCES "inbox_conversations"("id"),
  "priority" smallint NOT NULL DEFAULT 3,
  "idempotency_key" text NOT NULL,
  "recipient_phone_encrypted" text NOT NULL,
  "recipient_phone_hash" text NOT NULL,
  "message_text_encrypted" text NOT NULL,
  "media_file_name" text,
  "campaign_id" uuid REFERENCES "whatsapp_campaigns"("id"),
  "rule_id" uuid REFERENCES "whatsapp_automation_rules"("id"),
  "contact_id" uuid REFERENCES "contacts"("id"),
  "user_profile_id" uuid REFERENCES "user_profiles"("id"),
  "status" text NOT NULL DEFAULT 'pending',
  "attempts" integer NOT NULL DEFAULT 0,
  "scheduled_for" timestamptz NOT NULL DEFAULT now(),
  "next_attempt_at" timestamptz,
  "locked_at" timestamptz,
  "locked_by" text,
  "sent_at" timestamptz,
  "provider_message_id" text,
  "last_error" text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_outbound_queue_idempotency_unique" ON "whatsapp_outbound_queue" ("idempotency_key");
CREATE INDEX IF NOT EXISTS "whatsapp_outbound_queue_pending_idx" ON "whatsapp_outbound_queue" ("status", "priority", "scheduled_for");
CREATE INDEX IF NOT EXISTS "whatsapp_outbound_queue_campaign_idx"
  ON "whatsapp_outbound_queue" ("campaign_id")
  WHERE "campaign_id" IS NOT NULL;

-- 11. Registro anti-duplicado de disparos (cumpleaños 1 vez/año, alertas, campañas)
CREATE TABLE IF NOT EXISTS "whatsapp_dispatch_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "rule_id" uuid REFERENCES "whatsapp_automation_rules"("id"),
  "campaign_id" uuid REFERENCES "whatsapp_campaigns"("id"),
  "recipient_type" text NOT NULL,
  "recipient_id" uuid NOT NULL,
  "period_key" text NOT NULL,
  "outbound_queue_id" uuid REFERENCES "whatsapp_outbound_queue"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_dispatch_log_rule_unique"
  ON "whatsapp_dispatch_log" ("rule_id", "recipient_type", "recipient_id", "period_key")
  WHERE "rule_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_dispatch_log_campaign_unique"
  ON "whatsapp_dispatch_log" ("campaign_id", "recipient_type", "recipient_id")
  WHERE "campaign_id" IS NOT NULL;

-- 12. Reglas de integridad (NOT VALID e idempotentes)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_accounts_provider_check') THEN
    ALTER TABLE "whatsapp_accounts" ADD CONSTRAINT "whatsapp_accounts_provider_check"
      CHECK ("provider" IN ('baileys', 'meta', 'mock')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_accounts_status_check') THEN
    ALTER TABLE "whatsapp_accounts" ADD CONSTRAINT "whatsapp_accounts_status_check"
      CHECK ("status" IN ('disconnected', 'qr', 'connecting', 'connected', 'error')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_accounts_daily_limit_check') THEN
    ALTER TABLE "whatsapp_accounts" ADD CONSTRAINT "whatsapp_accounts_daily_limit_check"
      CHECK ("daily_limit" >= 1) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_accounts_command_check') THEN
    ALTER TABLE "whatsapp_accounts" ADD CONSTRAINT "whatsapp_accounts_command_check"
      CHECK ("command" IS NULL OR "command" IN ('connect', 'disconnect', 'reset_auth')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inbox_messages_type_check') THEN
    ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_type_check"
      CHECK ("message_type" IN ('text', 'audio', 'image', 'document', 'location', 'interactive', 'template', 'system')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inbox_messages_delivery_status_check') THEN
    ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_delivery_status_check"
      CHECK ("delivery_status" IS NULL OR "delivery_status" IN ('queued', 'sent', 'delivered', 'read', 'failed')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_sessions_flow_type_check') THEN
    ALTER TABLE "whatsapp_sessions" ADD CONSTRAINT "whatsapp_sessions_flow_type_check"
      CHECK ("flow_type" IN ('crear_ciudadano', 'registrar_incidencia', 'registrar_peticion', 'registrar_utilidad', 'auto_registro', 'unirme_brigada', 'crear_usuario')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_campaigns_kind_check') THEN
    ALTER TABLE "whatsapp_campaigns" ADD CONSTRAINT "whatsapp_campaigns_kind_check"
      CHECK ("kind" IN ('difusion', 'conmemorativo', 'cumpleanos', 'alerta')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_campaigns_status_check') THEN
    ALTER TABLE "whatsapp_campaigns" ADD CONSTRAINT "whatsapp_campaigns_status_check"
      CHECK ("status" IN ('borrador', 'aprobada', 'enviando', 'pausada', 'completada', 'cancelada')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_automation_rules_kind_check') THEN
    ALTER TABLE "whatsapp_automation_rules" ADD CONSTRAINT "whatsapp_automation_rules_kind_check"
      CHECK ("kind" IN ('cumpleanos', 'fecha_conmemorativa', 'agenda_diaria', 'incidencias_rezagadas', 'stock_bajo', 'alerta_incidencia', 'alerta_solicitud')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_automation_rules_month_check') THEN
    ALTER TABLE "whatsapp_automation_rules" ADD CONSTRAINT "whatsapp_automation_rules_month_check"
      CHECK ("month" IS NULL OR ("month" >= 1 AND "month" <= 12)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_automation_rules_day_check') THEN
    ALTER TABLE "whatsapp_automation_rules" ADD CONSTRAINT "whatsapp_automation_rules_day_check"
      CHECK ("day" IS NULL OR ("day" >= 1 AND "day" <= 31)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_automation_rules_hour_check') THEN
    ALTER TABLE "whatsapp_automation_rules" ADD CONSTRAINT "whatsapp_automation_rules_hour_check"
      CHECK ("send_hour" >= 0 AND "send_hour" <= 23) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_outbound_queue_priority_check') THEN
    ALTER TABLE "whatsapp_outbound_queue" ADD CONSTRAINT "whatsapp_outbound_queue_priority_check"
      CHECK ("priority" >= 1 AND "priority" <= 5) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_outbound_queue_status_check') THEN
    ALTER TABLE "whatsapp_outbound_queue" ADD CONSTRAINT "whatsapp_outbound_queue_status_check"
      CHECK ("status" IN ('pending', 'processing', 'sent', 'failed', 'dead_letter', 'cancelled')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_outbound_queue_attempts_check') THEN
    ALTER TABLE "whatsapp_outbound_queue" ADD CONSTRAINT "whatsapp_outbound_queue_attempts_check"
      CHECK ("attempts" >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_dispatch_log_recipient_type_check') THEN
    ALTER TABLE "whatsapp_dispatch_log" ADD CONSTRAINT "whatsapp_dispatch_log_recipient_type_check"
      CHECK ("recipient_type" IN ('contact', 'user')) NOT VALID;
  END IF;
END $$;
