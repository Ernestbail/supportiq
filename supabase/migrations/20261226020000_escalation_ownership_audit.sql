BEGIN;

-- =========================================================
-- 1. Extend ownership history to support system-generated events.
-- Existing events are treated as staff events.
-- =========================================================

ALTER TABLE public.conversation_ownership_events
    ADD COLUMN actor_type text NOT NULL DEFAULT 'staff';

ALTER TABLE public.conversation_ownership_events
    ALTER COLUMN changed_by DROP NOT NULL;

ALTER TABLE public.conversation_ownership_events
    DROP CONSTRAINT conversation_ownership_events_action_check;

ALTER TABLE public.conversation_ownership_events
    ADD CONSTRAINT conversation_ownership_events_action_check
    CHECK (
        action IN (
            'take_over',
            'assign',
            'reassign',
            'return_to_ai',
            'escalation_created',
            'escalation_assigned'
        )
    );

ALTER TABLE public.conversation_ownership_events
    ADD CONSTRAINT conversation_ownership_events_actor_type_check
    CHECK (
        (actor_type = 'staff' AND changed_by IS NOT NULL)
        OR
        (actor_type = 'system' AND changed_by IS NULL)
    );

-- =========================================================
-- 2. Replace escalation creation.
-- Duplicate requests must never overwrite a newer ownership
-- decision or create duplicate audit events.
-- =========================================================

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
    v_new_mode text;
BEGIN
    IF p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 100
    THEN
        RAISE EXCEPTION 'Invalid escalation reason.';
    END IF;

    IF p_details IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_details)) NOT BETWEEN 1 AND 10000
    THEN
        RAISE EXCEPTION 'Invalid escalation details.';
    END IF;

    -- Lock the conversation first. All ownership lifecycle
    -- operations must use this same lock order.
    SELECT c.*
    INTO v_conversation
    FROM public.conversations AS c
    WHERE c.id = p_conversation_id
      AND c.business_id = p_business_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Conversation not found.';
    END IF;

    IF v_conversation.status IN ('resolved', 'closed') THEN
        RAISE EXCEPTION 'Reopen the conversation before creating an escalation.';
    END IF;

    -- Return an existing active escalation without changing
    -- conversation ownership or writing another event.
    SELECT se.*
    INTO v_escalation
    FROM public.support_escalations AS se
    WHERE se.business_id = p_business_id
      AND se.conversation_id = p_conversation_id
      AND se.status IN ('pending', 'assigned')
    FOR UPDATE;

    IF FOUND THEN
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

    v_new_mode := 'waiting_for_staff';

    UPDATE public.conversations AS c
    SET handling_mode = v_new_mode
    WHERE c.id = p_conversation_id
      AND c.business_id = p_business_id;

    -- Record only a real ownership transition.
    IF v_conversation.handling_mode IS DISTINCT FROM v_new_mode THEN
        INSERT INTO public.conversation_ownership_events (
            business_id,
            conversation_id,
            previous_handling_mode,
            new_handling_mode,
            previous_assigned_to,
            new_assigned_to,
            changed_by,
            actor_type,
            action
        )
        VALUES (
            p_business_id,
            p_conversation_id,
            v_conversation.handling_mode,
            v_new_mode,
            v_conversation.assigned_to,
            v_conversation.assigned_to,
            NULL,
            'system',
            'escalation_created'
        );
    END IF;

    RETURN QUERY
    SELECT
        v_escalation.id,
        v_escalation.business_id,
        v_escalation.conversation_id,
        v_escalation.reason,
        v_escalation.details,
        v_escalation.status,
        v_escalation.created_at,
        true;
END;
$$;

REVOKE ALL ON FUNCTION public.create_support_escalation(
    uuid, uuid, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_support_escalation(
    uuid, uuid, text, text
) TO service_role;

-- =========================================================
-- 3. Replace escalation management.
-- The authenticated staff actor is passed by the server API.
-- The function independently validates actor and assignee.
-- =========================================================

DROP FUNCTION IF EXISTS public.manage_support_escalation(
    uuid, uuid, text, uuid
);

CREATE FUNCTION public.manage_support_escalation(
    p_business_id uuid,
    p_escalation_id uuid,
    p_action text,
    p_changed_by uuid,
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
    v_conversation public.conversations%ROWTYPE;
    v_escalation public.support_escalations%ROWTYPE;
    v_actor_role text;
    v_target_role text;
    v_new_mode text;
    v_new_assignee uuid;
BEGIN
    IF p_action IS NULL OR p_action NOT IN ('assign', 'resolve') THEN
        RAISE EXCEPTION 'Unsupported escalation action.';
    END IF;

    IF p_changed_by IS NULL THEN
        RAISE EXCEPTION 'Acting staff member is required.';
    END IF;

    IF p_action = 'assign' AND p_assigned_to IS NULL THEN
        RAISE EXCEPTION 'An assignee is required.';
    END IF;

    IF p_action = 'resolve' AND p_assigned_to IS NOT NULL THEN
        RAISE EXCEPTION 'Resolving an escalation cannot specify an assignee.';
    END IF;

    -- Verify the authenticated actor belongs to this business.
    SELECT bm.role
    INTO v_actor_role
    FROM public.business_members AS bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = p_changed_by
      AND bm.role IN ('owner', 'admin', 'agent');

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Acting user is not authorized for this business.';
    END IF;

    IF p_action = 'assign' THEN
        SELECT bm.role
        INTO v_target_role
        FROM public.business_members AS bm
        WHERE bm.business_id = p_business_id
          AND bm.user_id = p_assigned_to
          AND bm.role IN ('owner', 'admin', 'agent');

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Assignee is not an authorized member of this business.';
        END IF;

        IF p_assigned_to <> p_changed_by
           AND v_actor_role NOT IN ('owner', 'admin')
        THEN
            RAISE EXCEPTION 'Only owners and admins can assign another staff member.';
        END IF;
    END IF;

    -- Lock the conversation before locking the escalation.
    SELECT c.*
    INTO v_conversation
    FROM public.conversations AS c
    JOIN public.support_escalations AS se
      ON se.conversation_id = c.id
     AND se.business_id = c.business_id
    WHERE se.id = p_escalation_id
      AND se.business_id = p_business_id
    FOR UPDATE OF c;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_conversation.status IN ('resolved', 'closed') THEN
        RAISE EXCEPTION 'Reopen the conversation before managing its escalation.';
    END IF;

    -- Lock the escalation after the conversation.
    SELECT se.*
    INTO v_escalation
    FROM public.support_escalations AS se
    WHERE se.id = p_escalation_id
      AND se.business_id = p_business_id
      AND se.status IN ('pending', 'assigned')
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF p_action = 'assign'
       AND v_conversation.handling_mode = 'human'
       AND v_conversation.assigned_to IS NOT NULL
       AND v_conversation.assigned_to IS DISTINCT FROM p_assigned_to
    THEN
        RAISE EXCEPTION
            'Conversation already belongs to another staff member; use reassignment.';
    END IF;

    IF p_action = 'resolve' THEN
        UPDATE public.support_escalations AS se
        SET status = 'resolved',
            resolved_at = pg_catalog.now()
        WHERE se.id = p_escalation_id
          AND se.business_id = p_business_id
        RETURNING se.* INTO v_escalation;

        -- Resolution deliberately does not change conversation
        -- ownership. Returning to AI remains a separate action.

    ELSE
        UPDATE public.support_escalations AS se
        SET status = 'assigned',
            assigned_to = p_assigned_to
        WHERE se.id = p_escalation_id
          AND se.business_id = p_business_id
        RETURNING se.* INTO v_escalation;

        v_new_mode := 'human';
        v_new_assignee := p_assigned_to;

        UPDATE public.conversations AS c
        SET handling_mode = v_new_mode,
            assigned_to = v_new_assignee
        WHERE c.id = v_conversation.id
          AND c.business_id = p_business_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Linked conversation not found.';
        END IF;

        -- Record only a real ownership transition.
        IF v_conversation.handling_mode IS DISTINCT FROM v_new_mode
           OR v_conversation.assigned_to IS DISTINCT FROM v_new_assignee
        THEN
            INSERT INTO public.conversation_ownership_events (
                business_id,
                conversation_id,
                previous_handling_mode,
                new_handling_mode,
                previous_assigned_to,
                new_assigned_to,
                changed_by,
                actor_type,
                action
            )
            VALUES (
                p_business_id,
                v_conversation.id,
                v_conversation.handling_mode,
                v_new_mode,
                v_conversation.assigned_to,
                v_new_assignee,
                p_changed_by,
                'staff',
                'escalation_assigned'
            );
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

REVOKE ALL ON FUNCTION public.manage_support_escalation(
    uuid, uuid, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.manage_support_escalation(
    uuid, uuid, text, uuid, uuid
) TO service_role;

COMMIT;
