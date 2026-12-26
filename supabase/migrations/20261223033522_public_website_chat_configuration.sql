BEGIN;

ALTER TABLE public.business_settings
  ADD COLUMN public_chat_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN allowed_origins text[] NOT NULL DEFAULT '{}',
  ADD COLUMN require_contact_for_handoff boolean NOT NULL DEFAULT true,
  ADD COLUMN contact_phone_optional boolean NOT NULL DEFAULT true;

ALTER TABLE public.business_settings
  ADD CONSTRAINT business_settings_allowed_origins_check
  CHECK (
    cardinality(allowed_origins) <= 20
    AND array_position(allowed_origins, NULL) IS NULL
  );

GRANT UPDATE (
  public_chat_enabled,
  allowed_origins,
  require_contact_for_handoff,
  contact_phone_optional
)
ON public.business_settings TO authenticated;

COMMIT;
