-- =========================================================
-- Knowledge review and controlled publishing
-- =========================================================

BEGIN;

-- Extend the existing lifecycle without changing historical records.
ALTER TABLE public.business_knowledge_versions
    DROP CONSTRAINT business_knowledge_versions_status_check;

ALTER TABLE public.business_knowledge_versions
    ADD CONSTRAINT business_knowledge_versions_status_check
    CHECK (
        status IN (
            'draft',
            'in_review',
            'approved',
            'active',
            'superseded',
            'archived'
        )
    );

-- Human review metadata.
ALTER TABLE public.business_knowledge_versions
    ADD COLUMN submitted_by uuid REFERENCES auth.users(id),
    ADD COLUMN submitted_at timestamptz,
    ADD COLUMN rejected_by uuid REFERENCES auth.users(id),
    ADD COLUMN rejected_at timestamptz,
    ADD COLUMN review_notes text;

-- Version-specific indexing state.
-- Existing versions are marked legacy because their old document-level
-- Qdrant records have not yet been verified as version-specific.
ALTER TABLE public.business_knowledge_versions
    ADD COLUMN index_status text NOT NULL DEFAULT 'not_started',
    ADD COLUMN index_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN index_error text,
    ADD COLUMN indexed_at timestamptz;

UPDATE public.business_knowledge_versions
SET index_status = 'legacy'
WHERE status IN ('active', 'superseded');

ALTER TABLE public.business_knowledge_versions
    ADD CONSTRAINT business_knowledge_versions_index_status_check
    CHECK (
        index_status IN (
            'not_started',
            'pending',
            'indexed',
            'failed',
            'legacy'
        )
    ),
    ADD CONSTRAINT business_knowledge_versions_index_attempts_check
    CHECK (index_attempts >= 0);

CREATE INDEX business_knowledge_versions_review_queue_idx
    ON public.business_knowledge_versions (business_id, submitted_at)
    WHERE status = 'in_review';

CREATE INDEX business_knowledge_versions_index_queue_idx
    ON public.business_knowledge_versions (business_id, created_at)
    WHERE status = 'approved'
      AND index_status IN ('not_started', 'pending', 'failed');

COMMIT;

-- =========================================================
-- Append-only knowledge lifecycle audit history
-- =========================================================

BEGIN;

CREATE TABLE public.business_knowledge_review_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
    item_id uuid NOT NULL,
    version_id uuid NOT NULL,
    actor_id uuid REFERENCES auth.users(id),
    event_type text NOT NULL,
    from_status text,
    to_status text,
    notes text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT business_knowledge_review_events_item_fk
        FOREIGN KEY (item_id, business_id)
        REFERENCES public.business_knowledge_items(id, business_id)
        ON DELETE RESTRICT,

    CONSTRAINT business_knowledge_review_events_version_fk
        FOREIGN KEY (version_id, business_id)
        REFERENCES public.business_knowledge_versions(id, business_id)
        ON DELETE RESTRICT,

    CONSTRAINT business_knowledge_review_events_type_check
        CHECK (
            event_type IN (
                'draft_created',
                'submitted_for_review',
                'returned_to_draft',
                'approved',
                'indexing_started',
                'indexing_failed',
                'indexed',
                'published',
                'archived',
                'restored'
            )
        ),

    CONSTRAINT business_knowledge_review_events_metadata_check
        CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX business_knowledge_review_events_business_time_idx
    ON public.business_knowledge_review_events (business_id, created_at DESC);

CREATE INDEX business_knowledge_review_events_version_time_idx
    ON public.business_knowledge_review_events (version_id, created_at DESC);

ALTER TABLE public.business_knowledge_review_events
    ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Members can view knowledge review events"
    ON public.business_knowledge_review_events
    FOR SELECT
    TO authenticated
    USING (public.is_business_member(business_id));

REVOKE ALL ON TABLE public.business_knowledge_review_events
    FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.business_knowledge_review_events
    TO authenticated;

GRANT ALL ON TABLE public.business_knowledge_review_events
    TO service_role;

COMMIT;

-- =========================================================
-- Private helper for recording knowledge lifecycle events
-- =========================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.record_business_knowledge_event(
    p_business_id uuid,
    p_item_id uuid,
    p_version_id uuid,
    p_actor_id uuid,
    p_event_type text,
    p_from_status text DEFAULT NULL,
    p_to_status text DEFAULT NULL,
    p_notes text DEFAULT NULL,
    p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_event_id uuid;
BEGIN
    INSERT INTO public.business_knowledge_review_events (
        business_id,
        item_id,
        version_id,
        actor_id,
        event_type,
        from_status,
        to_status,
        notes,
        metadata
    )
    VALUES (
        p_business_id,
        p_item_id,
        p_version_id,
        p_actor_id,
        p_event_type,
        p_from_status,
        p_to_status,
        p_notes,
        COALESCE(p_metadata, '{}'::jsonb)
    )
    RETURNING id INTO v_event_id;

    RETURN v_event_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_business_knowledge_event(
    uuid, uuid, uuid, uuid, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
