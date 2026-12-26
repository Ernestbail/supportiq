CREATE OR REPLACE FUNCTION public.save_conversation_agent_state(
  p_business_id uuid,
  p_conversation_id uuid,
  p_state jsonb,
  p_expected_version integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  affected integer;
BEGIN
  IF jsonb_typeof(p_state) <> 'object' THEN
    RAISE EXCEPTION 'Agent state must be a JSON object';
  END IF;

  IF p_expected_version < 0 THEN
    RAISE EXCEPTION 'Invalid expected version';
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
    RETURN affected = 1;
  END IF;

  UPDATE public.conversation_agent_state
  SET
    state = p_state,
    version = version + 1,
    updated_at = now()
  WHERE conversation_id = p_conversation_id
    AND business_id = p_business_id
    AND version = p_expected_version;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.save_conversation_agent_state(
  uuid, uuid, jsonb, integer
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.save_conversation_agent_state(
  uuid, uuid, jsonb, integer
) TO service_role;
