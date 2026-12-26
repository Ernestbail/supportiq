-- SupportIQ: persistent, tenant-scoped human support escalations.

CREATE TABLE public.support_escalations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    reason text NOT NULL,
    details text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    assigned_to uuid,
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT support_escalations_reason_check
        CHECK (length(trim(reason)) BETWEEN 1 AND 100),

    CONSTRAINT support_escalations_details_check
        CHECK (length(trim(details)) BETWEEN 1 AND 10000),

    CONSTRAINT support_escalations_status_check
        CHECK (status IN ('pending', 'assigned', 'resolved', 'cancelled')),

    CONSTRAINT support_escalations_assignment_check
        CHECK (status <> 'assigned' OR assigned_to IS NOT NULL),

    CONSTRAINT support_escalations_resolution_check
        CHECK (
            (status = 'resolved' AND resolved_at IS NOT NULL)
            OR (status <> 'resolved' AND resolved_at IS NULL)
        ),

    CONSTRAINT support_escalations_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES public.conversations (business_id, id)
        ON DELETE CASCADE,

    CONSTRAINT support_escalations_assignee_fk
        FOREIGN KEY (business_id, assigned_to)
        REFERENCES public.business_members (business_id, user_id)
        ON DELETE RESTRICT
);

CREATE INDEX support_escalations_business_created_idx
    ON public.support_escalations (business_id, created_at DESC);

CREATE INDEX support_escalations_business_status_idx
    ON public.support_escalations (business_id, status, updated_at DESC);

CREATE INDEX support_escalations_conversation_idx
    ON public.support_escalations (business_id, conversation_id);

-- Only one active escalation per conversation.
CREATE UNIQUE INDEX support_escalations_one_active_per_conversation_idx
    ON public.support_escalations (business_id, conversation_id)
    WHERE status IN ('pending', 'assigned');

CREATE TRIGGER support_escalations_updated_at
    BEFORE UPDATE ON public.support_escalations
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.support_escalations ENABLE ROW LEVEL SECURITY;

-- Only owners, admins, and agents can read escalation records.
CREATE POLICY "Business staff can read support escalations"
    ON public.support_escalations
    FOR SELECT
    TO authenticated
    USING (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin', 'agent']::text[]
        )
    );

-- Staff can update operational fields only.
CREATE POLICY "Business staff can update support escalations"
    ON public.support_escalations
    FOR UPDATE
    TO authenticated
    USING (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin', 'agent']::text[]
        )
    )
    WITH CHECK (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin', 'agent']::text[]
        )
    );

-- No direct browser inserts or deletes.
REVOKE ALL ON public.support_escalations FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.support_escalations TO authenticated;

GRANT UPDATE (
    status,
    assigned_to,
    resolved_at
) ON public.support_escalations TO authenticated;

-- Trusted server-side operations manage escalation creation and lifecycle.
GRANT ALL ON public.support_escalations TO service_role;
