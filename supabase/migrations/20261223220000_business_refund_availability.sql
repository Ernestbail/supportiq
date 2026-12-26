BEGIN;

-- Refunds are disabled by default for every business.
ALTER TABLE public.business_settings
ADD COLUMN refunds_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.business_settings.refunds_enabled IS
'Whether this business offers refunds. Independent of refund policy and workflow eligibility. Defaults to disabled.';

-- Authenticated users may update this column, subject to the
-- existing owner/admin business_settings UPDATE RLS policy.
GRANT UPDATE (refunds_enabled)
ON TABLE public.business_settings
TO authenticated;

-- Preserve trusted server-side access.
GRANT ALL ON TABLE public.business_settings
TO service_role;

COMMIT;
