
BEGIN;

CREATE OR REPLACE FUNCTION public.get_business_payment_credential(
    p_business_id uuid,
    p_connection_id uuid
)
RETURNS TABLE (
    provider text,
    external_account_id text,
    credential text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT
        connection.provider,
        connection.external_account_id,
        secret.decrypted_secret
    FROM public.business_payment_connections AS connection
    INNER JOIN vault.decrypted_secrets AS secret
        ON secret.id = connection.vault_secret_id
    WHERE connection.business_id = p_business_id
      AND connection.id = p_connection_id
      AND connection.status = 'connected'
      AND connection.provider <> 'manual'
      AND connection.vault_secret_id IS NOT NULL;
$$;

COMMENT ON FUNCTION public.get_business_payment_credential(uuid, uuid) IS
'Returns credentials for a connected payment account belonging to the specified business. Restricted to trusted server operations.';

REVOKE ALL ON FUNCTION
    public.get_business_payment_credential(uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.get_business_payment_credential(uuid, uuid)
TO service_role;

COMMIT;
