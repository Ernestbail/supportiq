BEGIN;

-- Add recoverable worker-claim metadata.
ALTER TABLE public.business_knowledge_versions
    ADD COLUMN index_claim_token uuid,
    ADD COLUMN index_started_at timestamptz,
    ADD COLUMN index_lease_expires_at timestamptz;

-- Allow processing while a worker owns a lease.
ALTER TABLE public.business_knowledge_versions
    DROP CONSTRAINT IF EXISTS business_knowledge_versions_index_status_check;

ALTER TABLE public.business_knowledge_versions
    ADD CONSTRAINT business_knowledge_versions_index_status_check
    CHECK (
        index_status IN (
            'not_started',
            'pending',
            'processing',
            'indexed',
            'failed',
            'legacy'
        )
    );

-- Include processing records so expired leases can be recovered.
DROP INDEX IF EXISTS public.business_knowledge_versions_index_queue_idx;

CREATE INDEX business_knowledge_versions_index_queue_idx
    ON public.business_knowledge_versions (business_id, created_at)
    WHERE status = 'active'
      AND index_status IN (
          'not_started',
          'pending',
          'processing',
          'failed'
      );

-- Atomically claim one eligible active version.
CREATE OR REPLACE FUNCTION public.claim_next_business_knowledge_version(
    p_lease_seconds integer DEFAULT 300
)
RETURNS TABLE (
    id uuid,
    business_id uuid,
    item_id uuid,
    version_number integer,
    content text,
    item_key text,
    title text,
    category text,
    claim_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_lease_seconds integer :=
        greatest(60, least(coalesce(p_lease_seconds, 300), 900));
BEGIN
    -- Close exhausted jobs whose final worker lease has expired.
    UPDATE public.business_knowledge_versions
    SET
        index_status = 'failed',
        index_error =
            'Maximum of 5 indexing attempts reached; worker lease expired.',
        index_claim_token = NULL,
        index_started_at = NULL,
        index_lease_expires_at = NULL
    WHERE status = 'active'
      AND index_status = 'processing'
      AND index_attempts >= 5
      AND (
          index_lease_expires_at IS NULL
          OR index_lease_expires_at <= now()
      );

    RETURN QUERY
    WITH candidate AS (
        SELECT v.id
        FROM public.business_knowledge_versions AS v
        WHERE v.status = 'active'
          AND v.index_attempts < 5
          AND (
              v.index_status IN ('not_started', 'pending', 'failed')
              OR (
                  v.index_status = 'processing'
                  AND (
                      v.index_lease_expires_at IS NULL
                      OR v.index_lease_expires_at <= now()
                  )
              )
          )
        ORDER BY v.created_at, v.id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.business_knowledge_versions AS v
        SET
            index_status = 'processing',
            index_attempts = v.index_attempts + 1,
            index_claim_token = pg_catalog.gen_random_uuid(),
            index_started_at = now(),
            index_lease_expires_at =
                now() + pg_catalog.make_interval(secs => v_lease_seconds)
        FROM candidate AS c
        WHERE v.id = c.id
          AND v.status = 'active'
        RETURNING
            v.id AS version_id,
            v.business_id,
            v.item_id,
            v.version_number,
            v.content,
            v.index_claim_token
    )
    SELECT
        c.version_id,
        c.business_id,
        c.item_id,
        c.version_number,
        c.content,
        i.item_key,
        i.title,
        i.category,
        c.index_claim_token
    FROM claimed AS c
    JOIN public.business_knowledge_items AS i
      ON i.id = c.item_id
     AND i.business_id = c.business_id;
END;
$function$;

-- Only trusted server-side workers may claim indexing jobs.
REVOKE ALL ON FUNCTION
    public.claim_next_business_knowledge_version(integer)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.claim_next_business_knowledge_version(integer)
    TO service_role;


-- Mark indexing complete only when the worker still owns the claim.
CREATE OR REPLACE FUNCTION public.complete_business_knowledge_indexing(
    p_version_id uuid,
    p_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    UPDATE public.business_knowledge_versions
    SET
        index_status = 'indexed',
        indexed_at = now(),
        index_error = NULL,
        index_claim_token = NULL,
        index_started_at = NULL,
        index_lease_expires_at = NULL
    WHERE id = p_version_id
      AND status = 'active'
      AND index_status = 'processing'
      AND index_claim_token = p_claim_token
      AND index_lease_expires_at > now();

    RETURN FOUND;
END;
$function$;

-- Record failure only when the worker still owns the claim.
CREATE OR REPLACE FUNCTION public.fail_business_knowledge_indexing(
    p_version_id uuid,
    p_claim_token uuid,
    p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    UPDATE public.business_knowledge_versions
    SET
        index_status = 'failed',
        index_error = left(
            coalesce(
                nullif(btrim(p_error), ''),
                'Indexing failed'
            ),
            2000
        ),
        index_claim_token = NULL,
        index_started_at = NULL,
        index_lease_expires_at = NULL
    WHERE id = p_version_id
      AND status = 'active'
      AND index_status = 'processing'
      AND index_claim_token = p_claim_token
      AND index_lease_expires_at > now();

    RETURN FOUND;
END;
$function$;

-- Only trusted server-side workers may complete or fail indexing jobs.
REVOKE ALL ON FUNCTION
    public.complete_business_knowledge_indexing(uuid, uuid)
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.fail_business_knowledge_indexing(uuid, uuid, text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.complete_business_knowledge_indexing(uuid, uuid)
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.fail_business_knowledge_indexing(uuid, uuid, text)
    TO service_role;

COMMIT;
