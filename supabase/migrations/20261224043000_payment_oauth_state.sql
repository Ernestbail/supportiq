BEGIN;

-- Allow OAuth state records to reference a connection
-- while enforcing that it belongs to the same business.
ALTER TABLE public.business_payment_connections
ADD CONSTRAINT business_payment_connections_business_id_id_provider_unique
UNIQUE (business_id, id, provider);

CREATE TABLE public.payment_oauth_states (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    state_hash text NOT NULL UNIQUE
        CHECK (state_hash ~ '^[0-9a-f]{64}$'),

    provider text NOT NULL
        CHECK (provider IN ('square', 'stripe')),

    business_id uuid NOT NULL,

    connection_id uuid NOT NULL,

    initiated_by uuid NOT NULL
        REFERENCES auth.users(id) ON DELETE CASCADE,

    expires_at timestamptz NOT NULL,

    consumed_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT payment_oauth_states_business_connection_fk
        FOREIGN KEY (business_id, connection_id, provider)
        REFERENCES public.business_payment_connections (business_id, id, provider)
        ON DELETE CASCADE,

    CONSTRAINT payment_oauth_states_expiration_check
        CHECK (expires_at > created_at)
);

COMMENT ON TABLE public.payment_oauth_states IS
    'Private, short-lived, single-use OAuth state records for payment provider connections.';

COMMENT ON COLUMN public.payment_oauth_states.state_hash IS
    'SHA-256 hash of the OAuth state token. The raw token is never stored.';

CREATE INDEX payment_oauth_states_expiration_idx
ON public.payment_oauth_states (expires_at);

CREATE INDEX payment_oauth_states_connection_idx
ON public.payment_oauth_states (connection_id);

ALTER TABLE public.payment_oauth_states
ENABLE ROW LEVEL SECURITY;

-- No browser or authenticated-user access.
REVOKE ALL ON public.payment_oauth_states
FROM PUBLIC, anon, authenticated;

-- Trusted server-side operations only.
GRANT ALL ON public.payment_oauth_states
TO service_role;


-- Atomically consume a valid OAuth state.
-- A state can be consumed only once and only before expiration.
CREATE OR REPLACE FUNCTION public.consume_payment_oauth_state(
    p_state_hash text,
    p_provider text
)
RETURNS TABLE (
    business_id uuid,
    connection_id uuid,
    provider text,
    initiated_by uuid
)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    UPDATE public.payment_oauth_states AS state
    SET consumed_at = now()
    WHERE state.state_hash = p_state_hash
      AND state.provider = p_provider
      AND state.consumed_at IS NULL
      AND state.expires_at > now()
      AND p_state_hash ~ '^[0-9a-f]{64}$'
      AND p_provider IN ('square', 'stripe')
      AND EXISTS (
          SELECT 1
          FROM public.business_payment_connections AS connection
          WHERE connection.id = state.connection_id
            AND connection.business_id = state.business_id
            AND connection.provider = state.provider
            AND connection.status = 'pending'
            AND connection.external_account_id IS NULL
      )
      AND EXISTS (
          SELECT 1
          FROM public.business_members AS membership
          WHERE membership.business_id = state.business_id
            AND membership.user_id = state.initiated_by
            AND membership.role IN ('owner', 'admin')
      )
    RETURNING
        state.business_id,
        state.connection_id,
        state.provider,
        state.initiated_by;
$$;

COMMENT ON FUNCTION public.consume_payment_oauth_state(text, text) IS
    'Atomically consumes an unexpired, single-use payment OAuth state. Restricted to trusted server operations.';

REVOKE ALL ON FUNCTION
    public.consume_payment_oauth_state(text, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.consume_payment_oauth_state(text, text)
TO service_role;

COMMIT;
