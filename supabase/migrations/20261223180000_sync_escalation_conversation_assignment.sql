BEGIN;

CREATE OR REPLACE FUNCTION public.manage_support_escalation(
  p_business_id uuid,
  p_escalation_id uuid,
  p_action text,
  p_assigned_to uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  conversation_id uuid,
  status text,
  assigned_to uuid,
  resolved_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_escalation public.support_escalations%ROWTYPE;
  v_updated_at timestamptz;
BEGIN
  IF p_action NOT IN ('assign', 'resolve') THEN
    RAISE EXCEPTION 'Unsupported escalation action.';
  END IF;

  IF p_action = 'assign' AND p_assigned_to IS NULL THEN
    RAISE EXCEPTION 'An assignee is required.';
  END IF;

  UPDATE public.support_escalations AS se
  SET
    status = CASE
      WHEN p_action = 'assign' THEN 'assigned'
      ELSE 'resolved'
    END,
    assigned_to = CASE
      WHEN p_action = 'assign' THEN p_assigned_to
      ELSE se.assigned_to
    END,
    resolved_at = CASE
      WHEN p_action = 'resolve' THEN pg_catalog.now()
      ELSE se.resolved_at
    END
  WHERE se.id = p_escalation_id
    AND se.business_id = p_business_id
    AND se.status IN ('pending', 'assigned')
  RETURNING se.* INTO v_escalation;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_action = 'assign' THEN
    UPDATE public.conversations AS c
    SET assigned_to = p_assigned_to
    WHERE c.id = v_escalation.conversation_id
      AND c.business_id = p_business_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked conversation not found.';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    v_escalation.id,
    v_escalation.conversation_id,
    v_escalation.status,
    v_escalation.assigned_to,
    v_escalation.resolved_at,
    v_escalation.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.manage_support_escalation(uuid, uuid, text, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.manage_support_escalation(uuid, uuid, text, uuid)
TO service_role;

COMMIT;
