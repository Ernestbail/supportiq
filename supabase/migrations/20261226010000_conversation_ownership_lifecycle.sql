BEGIN;

-- 1. Append-only ownership history.
CREATE TABLE public.conversation_ownership_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    previous_handling_mode text NOT NULL,
    new_handling_mode text NOT NULL,
    previous_assigned_to uuid,
    new_assigned_to uuid,
    changed_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    action text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT conversation_ownership_events_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES public.conversations (business_id, id)
        ON DELETE CASCADE,

    CONSTRAINT conversation_ownership_events_previous_mode_check
        CHECK (previous_handling_mode IN ('ai', 'waiting_for_staff', 'human')),

    CONSTRAINT conversation_ownership_events_new_mode_check
        CHECK (new_handling_mode IN ('ai', 'waiting_for_staff', 'human')),

    CONSTRAINT conversation_ownership_events_action_check
        CHECK (action IN ('take_over', 'assign', 'reassign', 'return_to_ai'))
);

CREATE INDEX conversation_ownership_events_history_idx
    ON public.conversation_ownership_events
       (business_id, conversation_id, created_at DESC);

ALTER TABLE public.conversation_ownership_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Business staff can read ownership history"
    ON public.conversation_ownership_events
    FOR SELECT
    TO authenticated
    USING (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin', 'agent']::text[]
        )
    );

REVOKE ALL ON public.conversation_ownership_events
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.conversation_ownership_events TO authenticated;
GRANT SELECT, INSERT ON public.conversation_ownership_events TO service_role;


-- 2. Secure ownership lifecycle operation.
CREATE OR REPLACE FUNCTION public.manage_conversation_ownership(
    p_business_id uuid,
    p_conversation_id uuid,
    p_action text,
    p_changed_by uuid,
    p_assigned_to uuid DEFAULT NULL
)
RETURNS TABLE (
    conversation_id uuid,
    handling_mode text,
    assigned_to uuid,
    ownership_event_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_conversation public.conversations%ROWTYPE;
    v_actor_role text;
    v_target_role text;
    v_new_mode text;
    v_new_assignee uuid;
    v_event_id uuid;
BEGIN
    IF p_action IS NULL
       OR p_action NOT IN ('take_over', 'assign', 'reassign', 'return_to_ai') THEN
        RAISE EXCEPTION 'Unsupported ownership action.';
    END IF;

    IF p_changed_by IS NULL THEN
        RAISE EXCEPTION 'Acting staff member is required.';
    END IF;

    -- Serialize all ownership changes for this conversation.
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
        RAISE EXCEPTION 'Reopen the conversation before changing ownership.';
    END IF;

    -- Verify the actor belongs to this business with an allowed role.
    SELECT bm.role
    INTO v_actor_role
    FROM public.business_members AS bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = p_changed_by
      AND bm.role IN ('owner', 'admin', 'agent');

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Acting user is not authorized for this business.';
    END IF;

    IF p_action = 'return_to_ai' THEN
        IF p_assigned_to IS NOT NULL THEN
            RAISE EXCEPTION 'Returning to AI cannot specify an assignee.';
        END IF;

        IF v_actor_role NOT IN ('owner', 'admin')
           AND v_conversation.assigned_to IS DISTINCT FROM p_changed_by THEN
            RAISE EXCEPTION
                'Only the assigned staff member, an owner, or an admin can return this conversation to AI.';
        END IF;

        -- An active escalation must be resolved or cancelled separately.
        IF EXISTS (
            SELECT 1
            FROM public.support_escalations AS se
            WHERE se.business_id = p_business_id
              AND se.conversation_id = p_conversation_id
              AND se.status IN ('pending', 'assigned')
        ) THEN
            RAISE EXCEPTION
                'Resolve or cancel the active escalation before returning to AI.';
        END IF;

        v_new_mode := 'ai';
        v_new_assignee := NULL;

    ELSE
        IF p_action = 'take_over' THEN
            IF p_assigned_to IS NOT NULL THEN
                RAISE EXCEPTION 'Takeover assigns the conversation to the acting user.';
            END IF;

            IF v_conversation.handling_mode = 'human'
               AND v_conversation.assigned_to IS NOT NULL
               AND v_conversation.assigned_to <> p_changed_by THEN
                RAISE EXCEPTION
                    'Conversation belongs to another staff member; use reassignment.';
            END IF;

            v_new_assignee := p_changed_by;

        ELSE
            IF p_assigned_to IS NULL THEN
                RAISE EXCEPTION 'An assignee is required.';
            END IF;

            IF p_action = 'assign'
               AND v_conversation.handling_mode = 'human'
               AND v_conversation.assigned_to IS NOT NULL
               AND v_conversation.assigned_to <> p_assigned_to THEN
                RAISE EXCEPTION
                    'Conversation already belongs to another staff member; use reassignment.';
            END IF;

            IF p_action = 'reassign'
               AND (
                   v_conversation.handling_mode <> 'human'
                   OR v_conversation.assigned_to IS NULL
                   OR v_conversation.assigned_to = p_assigned_to
               ) THEN
                RAISE EXCEPTION
                    'Reassignment requires a currently assigned human-owned conversation and a different assignee.';
            END IF;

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
               AND v_actor_role NOT IN ('owner', 'admin') THEN
                RAISE EXCEPTION
                    'Only business owners and admins can assign another staff member.';
            END IF;

            IF p_action = 'reassign'
               AND v_actor_role NOT IN ('owner', 'admin') THEN
                RAISE EXCEPTION
                    'Only business owners and admins can reassign conversations.';
            END IF;

            v_new_assignee := p_assigned_to;
        END IF;

        v_new_mode := 'human';
    END IF;

    IF v_conversation.handling_mode = v_new_mode
       AND v_conversation.assigned_to IS NOT DISTINCT FROM v_new_assignee THEN
        RAISE EXCEPTION 'Conversation already has this ownership state.';
    END IF;

    UPDATE public.conversations AS c
    SET handling_mode = v_new_mode,
        assigned_to = v_new_assignee
    WHERE c.id = p_conversation_id
      AND c.business_id = p_business_id;

    INSERT INTO public.conversation_ownership_events (
        business_id,
        conversation_id,
        previous_handling_mode,
        new_handling_mode,
        previous_assigned_to,
        new_assigned_to,
        changed_by,
        action
    )
    VALUES (
        p_business_id,
        p_conversation_id,
        v_conversation.handling_mode,
        v_new_mode,
        v_conversation.assigned_to,
        v_new_assignee,
        p_changed_by,
        p_action
    )
    RETURNING id INTO v_event_id;

    RETURN QUERY
    SELECT
        p_conversation_id,
        v_new_mode,
        v_new_assignee,
        v_event_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manage_conversation_ownership(
    uuid, uuid, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.manage_conversation_ownership(
    uuid, uuid, text, uuid, uuid
) TO service_role;

COMMIT;
