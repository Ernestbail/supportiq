
BEGIN;

-- Remove the restriction that allowed only one account
-- per payment provider for each business.
ALTER TABLE public.business_payment_connections
DROP CONSTRAINT business_payment_connections_provider_unique;

-- Prevent duplicate connections to the same external
-- provider account within one business.
CREATE UNIQUE INDEX business_payment_connections_account_unique
ON public.business_payment_connections (
    business_id,
    provider,
    external_account_id
)
WHERE external_account_id IS NOT NULL;

COMMENT ON INDEX public.business_payment_connections_account_unique IS
'Allows multiple accounts per provider per business while preventing duplicate external account connections.';

COMMIT;
