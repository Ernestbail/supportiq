-- Keep conversation activity timestamps accurate.
CREATE OR REPLACE FUNCTION public.update_conversation_last_message_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.conversations
  SET
    last_message_at = NEW.created_at,
    updated_at = now()
  WHERE id = NEW.conversation_id
    AND business_id = NEW.business_id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS conversation_messages_update_last_message_at
ON public.conversation_messages;

CREATE TRIGGER conversation_messages_update_last_message_at
AFTER INSERT ON public.conversation_messages
FOR EACH ROW
EXECUTE FUNCTION public.update_conversation_last_message_at();

-- Remove conversations after 14 days without activity.
CREATE OR REPLACE FUNCTION public.delete_expired_conversations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.conversations
  WHERE COALESCE(last_message_at, created_at)
    < now() - interval '14 days';

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

-- Schedule daily cleanup at 03:00 UTC.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM cron.job
    WHERE jobname = 'supportiq-conversation-retention'
  ) THEN
    PERFORM cron.unschedule('supportiq-conversation-retention');
  END IF;

  PERFORM cron.schedule(
    'supportiq-conversation-retention',
    '0 3 * * *',
    'SELECT public.delete_expired_conversations();'
  );
END;
$$;

-- Prevent clients from invoking these privileged functions directly.
REVOKE ALL ON FUNCTION public.update_conversation_last_message_at()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.delete_expired_conversations()
FROM PUBLIC, anon, authenticated;
