BEGIN;

CREATE OR REPLACE FUNCTION public.renew_business_knowledge_indexing_lease(
  p_version_id uuid,
  p_claim_token uuid,
  p_lease_seconds integer DEFAULT 180
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.business_knowledge_versions
  SET index_lease_expires_at =
    pg_catalog.now() +
    pg_catalog.make_interval(
      secs => GREATEST(60, LEAST(COALESCE(p_lease_seconds, 180), 300))
    )
  WHERE id = p_version_id
    AND status = 'active'
    AND index_status = 'processing'
    AND index_claim_token = p_claim_token
    AND index_lease_expires_at > pg_catalog.now();

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.renew_business_knowledge_indexing_lease(uuid, uuid, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.renew_business_knowledge_indexing_lease(uuid, uuid, integer)
TO service_role;

COMMIT;
