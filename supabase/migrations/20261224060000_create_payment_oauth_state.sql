BEGIN;

-- Atomically create a pending payment connection and its
-- short-lived, single-use OAuth state.

CREATE OR REPLACE FUNCTION public.create_payment_oauth_state(
    p_business_id uuid,
    p_provider text,
    p_actor_user_id uuid,
    p_state_hash text,
    p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
    v_connection_id uuid;
BEGIN
    IF p_business_id IS NULL
       OR p_actor_user_id IS NULL
       OR p_provider IS NULL
       OR p_provider NOT IN ('square', 'stripe')
       OR p_state_hash IS NULL
       OR p_state_hash !~ '^[0-9a-f]{64}$'
       OR p_expires_at IS NULL
       OR p_expires_at <= now()
       OR p_expires_at > now() + interval '15 minutes' THEN
        RAISE EXCEPTION 'Invalid payment OAuth initiation details'
            USING ERRCODE = '22023';
    END IF;

    -- Verify the initiating user is still a business owner or admin.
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

    -- Create the pending connection.
    INSERT INTO public.business_payment_connections (
        business_id,
        provider,
        status
    )
    VALUES (
        p_business_id,
        p_provider,
        'pending'
    )
    RETURNING id INTO v_connection_id;

    -- Store only the hash of the raw OAuth state.
    INSERT INTO public.payment_oauth_states (
        state_hash,
        provider,
        business_id,
        connection_id,
        initiated_by,
        expires_at
    )
    VALUES (
        p_state_hash,
        p_provider,
        p_business_id,
        v_connection_id,
        p_actor_user_id,
        p_expires_at
    );

    RETURN v_connection_id;
END;
$function$;

ALTER FUNCTION public.create_payment_oauth_state(
    uuid, text, uuid, text, timestamptz
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_payment_oauth_state(
    uuid, text, uuid, text, timestamptz
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_payment_oauth_state(
    uuid, text, uuid, text, timestamptz
) TO service_role;

COMMIT;
