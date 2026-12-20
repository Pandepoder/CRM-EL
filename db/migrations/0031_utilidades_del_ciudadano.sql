-- Utilidades y apoyos entregados o solicitados por cada ciudadano.
--
-- Permite registrar tinacos, calentadores, despensas o cualquier otro objeto futuro
-- ligado a la ficha del ciudadano (desde la importación de Excel o manualmente en su ficha),
-- con folio, cantidad, fecha de solicitud, costo, anticipo, estado de entrega y notas cifradas.
--
-- COMPATIBLE CON LA VERSIÓN ANTERIOR DE LA APLICACIÓN: solo crea una tabla nueva, sus índices
-- y reglas NOT VALID dentro de un bloque DO idempotente. Escrita a mano.

CREATE TABLE IF NOT EXISTS "contact_utilities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contact_id" uuid NOT NULL REFERENCES "contacts"("id"),
  "item_name" text NOT NULL,
  "quantity" integer,
  "folio" text,
  "requested_at" timestamptz,
  "total_cost" double precision,
  "advance_amount" double precision,
  "delivery_status" text NOT NULL DEFAULT 'pendiente',
  "notes" text,
  "source" text NOT NULL DEFAULT 'manual',
  "source_sheet" text,
  "created_by_user_id" uuid NOT NULL REFERENCES "user_profiles"("id"),
  "client_request_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "contact_utilities_contact_idx" ON "contact_utilities" ("contact_id");
CREATE INDEX IF NOT EXISTS "contact_utilities_item_idx" ON "contact_utilities" ("item_name");
CREATE UNIQUE INDEX IF NOT EXISTS "contact_utilities_client_request_idx"
  ON "contact_utilities" ("client_request_id")
  WHERE "client_request_id" IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_utilities_quantity_check') THEN
    ALTER TABLE "contact_utilities" ADD CONSTRAINT "contact_utilities_quantity_check"
      CHECK ("quantity" IS NULL OR "quantity" > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_utilities_delivery_status_check') THEN
    ALTER TABLE "contact_utilities" ADD CONSTRAINT "contact_utilities_delivery_status_check"
      CHECK ("delivery_status" IN ('pendiente', 'entregado', 'liquidado', 'parcial')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_utilities_source_check') THEN
    ALTER TABLE "contact_utilities" ADD CONSTRAINT "contact_utilities_source_check"
      CHECK ("source" IN ('manual', 'importacion')) NOT VALID;
  END IF;
END $$;
