BEGIN;

CREATE TABLE public.public_chat_rate_limits (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    identifier_hash text NOT NULL,
    action text NOT NULL,
    window_started_at timestamptz NOT NULL DEFAULT now(),
    request_count integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT public_chat_rate_limits_hash_check
        CHECK (identifier_hash ~ '^[a-f0-9]{64}$'),

    CONSTRAINT public_chat_rate_limits_action_check
        CHECK (action IN ('initialize', 'message')),

    CONSTRAINT public_chat_rate_limits_count_check
        CHECK (request_count > 0),

    CONSTRAINT public_chat_rate_limits_unique
        UNIQUE (identifier_hash, action)
);

CREATE INDEX public_chat_rate_limits_window_idx
    ON public.public_chat_rate_limits (window_started_at);

ALTER TABLE public.public_chat_rate_limits
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.public_chat_rate_limits
    FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.public_chat_rate_limits
    TO service_role;

CREATE OR REPLACE FUNCTION public.check_public_chat_rate_limit(
    p_identifier_hash text,
    p_action text,
    p_max_requests integer,
    p_window_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_allowed boolean;
BEGIN
    IF p_identifier_hash !~ '^[a-f0-9]{64}$'
       OR p_action NOT IN ('initialize', 'message')
       OR p_max_requests < 1
       OR p_window_seconds < 1 THEN
        RAISE EXCEPTION 'Invalid rate limit parameters';
    END IF;

    INSERT INTO public.public_chat_rate_limits (
        identifier_hash,
        action,
        window_started_at,
        request_count
    )
    VALUES (
        p_identifier_hash,
        p_action,
        now(),
        1
    )
    ON CONFLICT (identifier_hash, action)
    DO UPDATE SET
        window_started_at = CASE
            WHEN public.public_chat_rate_limits.window_started_at
                 <= now() - make_interval(secs => p_window_seconds)
            THEN now()
            ELSE public.public_chat_rate_limits.window_started_at
        END,
        request_count = CASE
            WHEN public.public_chat_rate_limits.window_started_at
                 <= now() - make_interval(secs => p_window_seconds)
            THEN 1
            ELSE public.public_chat_rate_limits.request_count + 1
        END
    RETURNING request_count <= p_max_requests
    INTO v_allowed;

    RETURN v_allowed;
END;
$$;

REVOKE ALL ON FUNCTION public.check_public_chat_rate_limit(
    text, text, integer, integer
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.check_public_chat_rate_limit(
    text, text, integer, integer
) TO service_role;

COMMIT;