BEGIN;

CREATE TABLE public.business_payment_connections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    business_id uuid NOT NULL
        REFERENCES public.businesses(id) ON DELETE RESTRICT,

    provider text NOT NULL
        CHECK (provider ~ '^[a-z][a-z0-9_-]{1,49}$'),

    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN (
            'pending',
            'connected',
            'error',
            'disconnected'
        )),

    external_account_id text,

    -- Private Vault reference. Never expose through authenticated queries.
    vault_secret_id uuid,

    connected_at timestamptz,
    disconnected_at timestamptz,

    last_error_code text,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT business_payment_connections_provider_unique
        UNIQUE (business_id, provider),

    CONSTRAINT business_payment_connections_secret_status_check
        CHECK (
            status <> 'connected'
            OR provider = 'manual'
            OR vault_secret_id IS NOT NULL
        ),

    CONSTRAINT business_payment_connections_disconnected_check
        CHECK (
            status <> 'disconnected'
            OR disconnected_at IS NOT NULL
        )
);

COMMENT ON TABLE public.business_payment_connections IS
    'Business-scoped payment provider connections. Provider credentials are stored in Supabase Vault.';

COMMENT ON COLUMN public.business_payment_connections.vault_secret_id IS
    'Private reference to a credential stored in Supabase Vault. Never expose to authenticated clients.';

COMMENT ON COLUMN public.business_payment_connections.external_account_id IS
    'Non-secret account identifier assigned by the payment provider.';

ALTER TABLE public.business_payment_connections
    ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Business members can view payment connections"
    ON public.business_payment_connections
    FOR SELECT
    TO authenticated
    USING (
        public.is_business_member(business_id)
    );

-- No direct client-side writes or access to Vault references.
REVOKE ALL ON public.business_payment_connections
    FROM PUBLIC, anon, authenticated;

-- Grant only safe columns to authenticated business members.
GRANT SELECT (
    id,
    business_id,
    provider,
    status,
    external_account_id,
    connected_at,
    disconnected_at,
    last_error_code,
    created_at,
    updated_at
)
ON public.business_payment_connections
TO authenticated;

-- Trusted server-side operations only.
GRANT ALL ON public.business_payment_connections
    TO service_role;

CREATE TRIGGER set_business_payment_connections_updated_at
    BEFORE UPDATE ON public.business_payment_connections
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

COMMIT;
