
BEGIN;

-- ============================================================
-- SUPPORTIQ PAYMENT CREDENTIAL LIFECYCLE
-- Local development migration.
-- ============================================================

-- A Vault secret must belong to exactly one payment connection.
-- The earlier inspection found no duplicate references.

CREATE UNIQUE INDEX IF NOT EXISTS
    business_payment_connections_vault_secret_id_unique
ON public.business_payment_connections (vault_secret_id)
WHERE vault_secret_id IS NOT NULL;


-- Remove the original draft signatures if they were previously
-- executed accidentally. These functions are not used by the
-- revised application interface.

DROP FUNCTION IF EXISTS
    public.complete_business_payment_connection(
        uuid, uuid, text, text, jsonb, uuid
    );

DROP FUNCTION IF EXISTS
    public.rotate_business_payment_credential(
        uuid, uuid, text, text, jsonb
    );

DROP FUNCTION IF EXISTS
    public.disconnect_business_payment_connection(
        uuid, uuid, text
    );


-- ============================================================
-- 1. ATOMIC OAUTH COMPLETION AND CREDENTIAL STORAGE
-- ============================================================

CREATE OR REPLACE FUNCTION
public.complete_business_payment_connection(
    p_state_hash text,
    p_provider text,
    p_external_account_id text,
    p_credential jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
    v_business_id uuid;
    v_connection_id uuid;
    v_provider text;
    v_initiated_by uuid;
    v_connection public.business_payment_connections%ROWTYPE;
    v_secret_id uuid;
BEGIN
    IF p_state_hash IS NULL
       OR p_state_hash !~ '^[0-9a-f]{64}$'
       OR p_provider IS NULL
       OR p_provider NOT IN ('square', 'stripe')
       OR p_external_account_id IS NULL
       OR btrim(p_external_account_id) = ''
       OR p_credential IS NULL
       OR jsonb_typeof(p_credential) <> 'object'
       OR p_credential = '{}'::jsonb THEN

        RAISE EXCEPTION 'Invalid payment connection details'
            USING ERRCODE = '22023';
    END IF;

    -- Consume the state inside this transaction.
    -- A failure below rolls back this state consumption too.

    SELECT
        consumed.business_id,
        consumed.connection_id,
        consumed.provider,
        consumed.initiated_by
    INTO
        v_business_id,
        v_connection_id,
        v_provider,
        v_initiated_by
    FROM public.consume_payment_oauth_state(
        p_state_hash,
        p_provider
    ) AS consumed;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'OAuth state is invalid, expired, or already consumed'
            USING ERRCODE = '28000';
    END IF;

    -- Confirm the initiating user still has the required role.

    PERFORM 1
    FROM public.business_members AS membership
    WHERE membership.business_id = v_business_id
      AND membership.user_id = v_initiated_by
      AND membership.role IN ('owner', 'admin')
    FOR KEY SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Business authorization is no longer valid'
            USING ERRCODE = '42501';
    END IF;

    -- Lock the exact pending connection.

    SELECT connection.*
    INTO v_connection
    FROM public.business_payment_connections AS connection
    WHERE connection.id = v_connection_id
      AND connection.business_id = v_business_id
      AND connection.provider = v_provider
    FOR UPDATE;

    IF NOT FOUND
       OR v_connection.status <> 'pending'
       OR v_connection.external_account_id IS NOT NULL
       OR v_connection.vault_secret_id IS NOT NULL THEN

        RAISE EXCEPTION
            'Payment connection is not eligible for completion'
            USING ERRCODE = '55000';
    END IF;

    -- Store the credential in Vault.

    v_secret_id := vault.create_secret(
        p_credential::text,
        'supportiq:' || v_provider || ':' || v_connection_id::text,
        'SupportIQ payment credential for business '
            || v_business_id::text,
        NULL::uuid
    );

    IF v_secret_id IS NULL THEN
        RAISE EXCEPTION 'Vault did not return a credential identifier'
            USING ERRCODE = '55000';
    END IF;

    -- Activate the exact business connection.

    UPDATE public.business_payment_connections
    SET status = 'connected',
        external_account_id = p_external_account_id,
        vault_secret_id = v_secret_id,
        connected_at = now(),
        disconnected_at = NULL,
        last_error_code = NULL,
        updated_at = now()
    WHERE id = v_connection_id
      AND business_id = v_business_id
      AND provider = v_provider
      AND status = 'pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to activate payment connection'
            USING ERRCODE = '55000';
    END IF;

    RETURN v_secret_id;
END;
$function$;


-- ============================================================
-- 2. ROTATE AN EXISTING CREDENTIAL
-- ============================================================

CREATE OR REPLACE FUNCTION
public.rotate_business_payment_credential(
    p_business_id uuid,
    p_connection_id uuid,
    p_provider text,
    p_external_account_id text,
    p_credential jsonb,
    p_actor_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
    v_connection public.business_payment_connections%ROWTYPE;
BEGIN
    IF p_business_id IS NULL
       OR p_connection_id IS NULL
       OR p_actor_user_id IS NULL
       OR p_provider IS NULL
       OR p_provider NOT IN ('square', 'stripe')
       OR p_external_account_id IS NULL
       OR btrim(p_external_account_id) = ''
       OR p_credential IS NULL
       OR jsonb_typeof(p_credential) <> 'object'
       OR p_credential = '{}'::jsonb THEN

        RAISE EXCEPTION 'Invalid payment credential details'
            USING ERRCODE = '22023';
    END IF;

    -- Check that the actor is an owner or administrator.
    -- The application must authenticate the actor independently.

    PERFORM 1
    FROM public.business_members AS membership
    WHERE membership.business_id = p_business_id
      AND membership.user_id = p_actor_user_id
      AND membership.role IN ('owner', 'admin')
    FOR KEY SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Business authorization required'
            USING ERRCODE = '42501';
    END IF;

    SELECT connection.*
    INTO v_connection
    FROM public.business_payment_connections AS connection
    WHERE connection.id = p_connection_id
      AND connection.business_id = p_business_id
      AND connection.provider = p_provider
    FOR UPDATE;

    IF NOT FOUND
       OR v_connection.status <> 'connected'
       OR v_connection.external_account_id <> p_external_account_id
       OR v_connection.vault_secret_id IS NULL THEN

        RAISE EXCEPTION
            'Payment connection identity or status mismatch'
            USING ERRCODE = '55000';
    END IF;

    -- Lock and verify the exact Vault record.

    PERFORM 1
    FROM vault.secrets AS secret
    WHERE secret.id = v_connection.vault_secret_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Stored payment credential is unavailable'
            USING ERRCODE = '55000';
    END IF;

    PERFORM vault.update_secret(
        v_connection.vault_secret_id,
        p_credential::text,
        'supportiq:' || p_provider || ':' || p_connection_id::text,
        'SupportIQ payment credential for business '
            || p_business_id::text,
        NULL::uuid
    );

    UPDATE public.business_payment_connections
    SET updated_at = now(),
        last_error_code = NULL
    WHERE id = p_connection_id
      AND business_id = p_business_id
      AND provider = p_provider;
END;
$function$;


-- ============================================================
-- 3. DISCONNECT A PAYMENT ACCOUNT
-- ============================================================

CREATE OR REPLACE FUNCTION
public.disconnect_business_payment_connection(
    p_business_id uuid,
    p_connection_id uuid,
    p_provider text,
    p_actor_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
    v_connection public.business_payment_connections%ROWTYPE;
    v_deleted_count integer;
BEGIN
    IF p_business_id IS NULL
       OR p_connection_id IS NULL
       OR p_actor_user_id IS NULL
       OR p_provider IS NULL
       OR p_provider NOT IN ('square', 'stripe') THEN

        RAISE EXCEPTION 'Invalid payment disconnection details'
            USING ERRCODE = '22023';
    END IF;

    PERFORM 1
    FROM public.business_members AS membership
    WHERE membership.business_id = p_business_id
      AND membership.user_id = p_actor_user_id
      AND membership.role IN ('owner', 'admin')
    FOR KEY SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Business authorization required'
            USING ERRCODE = '42501';
    END IF;

    SELECT connection.*
    INTO v_connection
    FROM public.business_payment_connections AS connection
    WHERE connection.id = p_connection_id
      AND connection.business_id = p_business_id
      AND connection.provider = p_provider
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment connection not found'
            USING ERRCODE = 'P0002';
    END IF;

    -- Idempotent disconnect.

    IF v_connection.status = 'disconnected'
       AND v_connection.vault_secret_id IS NULL THEN
        RETURN;
    END IF;

    IF v_connection.vault_secret_id IS NOT NULL THEN

        -- Lock the exact secret before deleting it.

        PERFORM 1
        FROM vault.secrets AS secret
        WHERE secret.id = v_connection.vault_secret_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Stored payment credential is unavailable'
                USING ERRCODE = '55000';
        END IF;

        DELETE FROM vault.secrets
        WHERE id = v_connection.vault_secret_id;

        GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

        IF v_deleted_count <> 1 THEN
            RAISE EXCEPTION 'Unable to remove stored payment credential'
                USING ERRCODE = '55000';
        END IF;
    END IF;

    -- Retain historical connection information.

    UPDATE public.business_payment_connections
    SET status = 'disconnected',
        vault_secret_id = NULL,
        disconnected_at = now(),
        last_error_code = NULL,
        updated_at = now()
    WHERE id = p_connection_id
      AND business_id = p_business_id
      AND provider = p_provider;
END;
$function$;


-- ============================================================
-- 4. OWNERSHIP AND EXECUTION PERMISSIONS
-- ============================================================

ALTER FUNCTION
    public.complete_business_payment_connection(
        text, text, text, jsonb
    )
OWNER TO postgres;

ALTER FUNCTION
    public.rotate_business_payment_credential(
        uuid, uuid, text, text, jsonb, uuid
    )
OWNER TO postgres;

ALTER FUNCTION
    public.disconnect_business_payment_connection(
        uuid, uuid, text, uuid
    )
OWNER TO postgres;


REVOKE ALL ON FUNCTION
    public.complete_business_payment_connection(
        text, text, text, jsonb
    )
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.rotate_business_payment_credential(
        uuid, uuid, text, text, jsonb, uuid
    )
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.disconnect_business_payment_connection(
        uuid, uuid, text, uuid
    )
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
    public.complete_business_payment_connection(
        text, text, text, jsonb
    )
TO service_role;

GRANT EXECUTE ON FUNCTION
    public.rotate_business_payment_credential(
        uuid, uuid, text, text, jsonb, uuid
    )
TO service_role;

GRANT EXECUTE ON FUNCTION
    public.disconnect_business_payment_connection(
        uuid, uuid, text, uuid
    )
TO service_role;


COMMIT;
