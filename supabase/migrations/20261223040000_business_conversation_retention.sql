BEGIN;

-- NULL means unlimited retention.
-- A positive number means the business-selected retention period in days.
ALTER TABLE public.business_settings
ADD COLUMN conversation_retention_days integer DEFAULT NULL;

ALTER TABLE public.business_settings
ADD CONSTRAINT business_settings_conversation_retention_days_check
CHECK (
  conversation_retention_days IS NULL
  OR conversation_retention_days BETWEEN 1 AND 36500
);

-- Replace the universal 14-day deletion rule with tenant-specific retention.
-- Only resolved/closed conversations without escalation records are eligible.
CREATE OR REPLACE FUNCTION public.delete_expired_conversations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.conversations AS c
  USING public.business_settings AS bs
  WHERE bs.business_id = c.business_id
    AND bs.conversation_retention_days IS NOT NULL
    AND c.status IN ('resolved', 'closed')
    AND COALESCE(c.last_message_at, c.created_at)
        < pg_catalog.now() - pg_catalog.make_interval(days => bs.conversation_retention_days)
    AND NOT EXISTS (
      SELECT 1
      FROM public.support_escalations AS se
      WHERE se.business_id = c.business_id
        AND se.conversation_id = c.id
    );

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_expired_conversations()
FROM PUBLIC, anon, authenticated;

COMMIT;
