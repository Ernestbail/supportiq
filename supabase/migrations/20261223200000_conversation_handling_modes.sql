BEGIN;

-- 1. Add explicit conversation ownership.
ALTER TABLE public.conversations
ADD COLUMN handling_mode text NOT NULL DEFAULT 'ai';

ALTER TABLE public.conversations
ADD CONSTRAINT conversations_handling_mode_check
CHECK (handling_mode IN ('ai', 'waiting_for_staff', 'human'));

-- 2. Preserve existing ownership when migrating.
UPDATE public.conversations AS c
SET handling_mode = CASE
  WHEN EXISTS (
    SELECT 1
    FROM public.support_escalations AS se
    WHERE se.business_id = c.business_id
      AND se.conversation_id = c.id
      AND se.status = 'assigned'
  ) THEN 'human'
  WHEN EXISTS (
    SELECT 1
    FROM public.support_escalations AS se
    WHERE se.business_id = c.business_id
      AND se.conversation_id = c.id
      AND se.status = 'pending'
  ) THEN 'waiting_for_staff'
  WHEN c.assigned_to IS NOT NULL THEN 'human'
  ELSE 'ai'
END;

-- 3. Atomically create an escalation and pause AI handling.
CREATE OR REPLACE FUNCTION public.create_support_escalation(
  p_business_id uuid,
  p_conversation_id uuid,
  p_reason text,
  p_details text
)
RETURNS TABLE (
  id uuid,
  business_id uuid,
  conversation_id uuid,
  reason text,
  details text,
  status text,
  created_at timestamptz,
  created boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conversation public.conversations%ROWTYPE;
  v_escalation public.support_escalations%ROWTYPE;
  v_created boolean;
BEGIN
  IF p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid escalation reason.';
  END IF;

  IF p_details IS NULL OR pg_catalog.length(pg_catalog.btrim(p_details)) NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'Invalid escalation details.';
  END IF;

  SELECT c.*
  INTO v_conversation
  FROM public.conversations AS c
  WHERE c.id = p_conversation_id
    AND c.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation not found.';
  END IF;

  -- Return the existing active escalation instead of creating a duplicate.
  SELECT se.*
  INTO v_escalation
  FROM public.support_escalations AS se
  WHERE se.business_id = p_business_id
    AND se.conversation_id = p_conversation_id
    AND se.status IN ('pending', 'assigned')
  FOR UPDATE;

  IF FOUND THEN
    UPDATE public.conversations AS c
    SET handling_mode = CASE
      WHEN v_escalation.status = 'assigned' THEN 'human'
      ELSE 'waiting_for_staff'
    END
    WHERE c.id = p_conversation_id
      AND c.business_id = p_business_id;

    RETURN QUERY
    SELECT
      v_escalation.id,
      v_escalation.business_id,
      v_escalation.conversation_id,
      v_escalation.reason,
      v_escalation.details,
      v_escalation.status,
      v_escalation.created_at,
      false;
    RETURN;
  END IF;

  IF v_conversation.handling_mode = 'human' THEN
    RAISE EXCEPTION 'Conversation is currently owned by human support.';
  END IF;

  INSERT INTO public.support_escalations (
    business_id,
    conversation_id,
    reason,
    details
  )
  VALUES (
    p_business_id,
    p_conversation_id,
    pg_catalog.btrim(p_reason),
    pg_catalog.btrim(p_details)
  )
  RETURNING * INTO v_escalation;

  UPDATE public.conversations AS c
  SET handling_mode = 'waiting_for_staff'
  WHERE c.id = p_conversation_id
    AND c.business_id = p_business_id;

  v_created := true;

  RETURN QUERY
  SELECT
    v_escalation.id,
    v_escalation.business_id,
    v_escalation.conversation_id,
    v_escalation.reason,
    v_escalation.details,
    v_escalation.status,
    v_escalation.created_at,
    v_created;
END;
$$;

-- 4. Update assignment lifecycle to synchronize conversation ownership.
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
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('assign', 'resolve') THEN
    RAISE EXCEPTION 'Unsupported escalation action.';
  END IF;

  IF p_action = 'assign' AND p_assigned_to IS NULL THEN
    RAISE EXCEPTION 'An assignee is required.';
  END IF;

  -- Lock the conversation first to serialize ownership changes.
  SELECT c.id
  INTO v_escalation.conversation_id
  FROM public.support_escalations AS se
  JOIN public.conversations AS c
    ON c.id = se.conversation_id
   AND c.business_id = se.business_id
  WHERE se.id = p_escalation_id
    AND se.business_id = p_business_id
  FOR UPDATE OF c;

  IF NOT FOUND THEN
    RETURN;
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
    SET
      assigned_to = p_assigned_to,
      handling_mode = 'human'
    WHERE c.id = v_escalation.conversation_id
      AND c.business_id = p_business_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked conversation not found.';
    END IF;
  END IF;

  -- Resolving an escalation deliberately does not resume AI handling.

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

-- 5. Restrict trusted server-side RPC execution.
REVOKE ALL ON FUNCTION public.create_support_escalation(uuid, uuid, text, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_support_escalation(uuid, uuid, text, text)
TO service_role;

REVOKE ALL ON FUNCTION public.manage_support_escalation(uuid, uuid, text, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.manage_support_escalation(uuid, uuid, text, uuid)
TO service_role;

COMMIT;
