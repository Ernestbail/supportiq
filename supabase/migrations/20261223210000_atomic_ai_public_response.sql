CREATE OR REPLACE FUNCTION public.commit_ai_public_response(
  p_business_id uuid,
  p_conversation_id uuid,
  p_state jsonb,
  p_expected_version integer,
  p_response text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  conversation_status text;
  conversation_mode text;
  affected integer;
BEGIN
  IF p_state IS NULL OR jsonb_typeof(p_state) <> 'object' THEN
    RAISE EXCEPTION 'Agent state must be a JSON object';
  END IF;

  IF p_expected_version IS NULL OR p_expected_version < 0 THEN
    RAISE EXCEPTION 'Invalid expected state version';
  END IF;

  IF p_response IS NULL
     OR length(trim(p_response)) NOT BETWEEN 1 AND 20000 THEN
    RAISE EXCEPTION 'Invalid assistant response';
  END IF;

  SELECT c.status, c.handling_mode
  INTO conversation_status, conversation_mode
  FROM public.conversations AS c
  WHERE c.id = p_conversation_id
    AND c.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF conversation_mode <> 'ai'
     OR conversation_status IN ('resolved', 'closed') THEN
    RETURN false;
  END IF;

  IF p_expected_version = 0 THEN
    INSERT INTO public.conversation_agent_state (
      business_id,
      conversation_id,
      state,
      version,
      updated_at
    )
    VALUES (
      p_business_id,
      p_conversation_id,
      p_state,
      1,
      now()
    )
    ON CONFLICT (conversation_id) DO NOTHING;

    GET DIAGNOSTICS affected = ROW_COUNT;

    IF affected <> 1 THEN
      RETURN false;
    END IF;
  ELSE
    UPDATE public.conversation_agent_state
    SET
      state = p_state,
      version = version + 1,
      updated_at = now()
    WHERE business_id = p_business_id
      AND conversation_id = p_conversation_id
      AND version = p_expected_version;

    GET DIAGNOSTICS affected = ROW_COUNT;

    IF affected <> 1 THEN
      RETURN false;
    END IF;
  END IF;

  INSERT INTO public.conversation_messages (
    business_id,
    conversation_id,
    sender_type,
    visibility,
    content
  )
  VALUES (
    p_business_id,
    p_conversation_id,
    'assistant',
    'public',
    p_response
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_ai_public_response(
  uuid, uuid, jsonb, integer, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.commit_ai_public_response(
  uuid, uuid, jsonb, integer, text
) TO service_role;
