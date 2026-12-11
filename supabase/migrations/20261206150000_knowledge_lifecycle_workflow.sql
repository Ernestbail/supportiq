-- SupportIQ knowledge lifecycle workflow.
-- Draft -> in_review -> approved -> active; lifecycle writes use controlled RPCs.
-- This file is prepared for local review only. It is not deployed.

BEGIN;

-- Agents may create items and their own clean draft versions.
DROP POLICY IF EXISTS "Owners and admins can create knowledge items"
    ON public.business_knowledge_items;
CREATE POLICY "Knowledge contributors can create items"
    ON public.business_knowledge_items
    FOR INSERT TO authenticated
    WITH CHECK (
        public.has_business_role(business_id, ARRAY['owner', 'admin', 'agent']::text[])
        AND created_by = (SELECT auth.uid())
    );
GRANT INSERT ON TABLE public.business_knowledge_items TO authenticated;

DROP POLICY IF EXISTS "Owners and admins can create knowledge versions"
    ON public.business_knowledge_versions;
CREATE POLICY "Knowledge contributors can create draft versions"
    ON public.business_knowledge_versions
    FOR INSERT TO authenticated
    WITH CHECK (
        public.has_business_role(business_id, ARRAY['owner', 'admin', 'agent']::text[])
        AND status = 'draft'
        AND created_by = (SELECT auth.uid())
        AND approved_by IS NULL AND approved_at IS NULL
        AND submitted_by IS NULL AND submitted_at IS NULL
        AND rejected_by IS NULL AND rejected_at IS NULL
        AND superseded_at IS NULL AND superseded_by IS NULL
        AND archived_at IS NULL AND archived_by IS NULL
    );
GRANT SELECT, INSERT ON TABLE public.business_knowledge_versions TO authenticated;
REVOKE UPDATE, DELETE ON TABLE public.business_knowledge_versions FROM authenticated;

-- Published versions also enter the indexing queue. The previous partial index
-- covered approved versions only, so include active versions awaiting indexing.
DROP INDEX IF EXISTS public.business_knowledge_versions_index_queue_idx;
CREATE INDEX business_knowledge_versions_index_queue_idx
    ON public.business_knowledge_versions (business_id, created_at)
    WHERE status = 'active'
      AND index_status IN ('not_started', 'pending', 'failed');

-- Audit events are readable by tenant members but cannot be changed by clients.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.business_knowledge_review_events
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.business_knowledge_review_events TO authenticated;
GRANT SELECT, INSERT ON TABLE public.business_knowledge_review_events TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_business_knowledge_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION 'Knowledge review events are append-only.';
END;
$function$;

DROP TRIGGER IF EXISTS business_knowledge_review_events_immutable
    ON public.business_knowledge_review_events;
CREATE TRIGGER business_knowledge_review_events_immutable
    BEFORE UPDATE OR DELETE ON public.business_knowledge_review_events
    FOR EACH ROW EXECUTE FUNCTION public.prevent_business_knowledge_event_mutation();
REVOKE ALL ON FUNCTION public.prevent_business_knowledge_event_mutation()
    FROM PUBLIC, anon, authenticated, service_role;

-- New records must be clean drafts. Transition metadata must match the actor.
CREATE OR REPLACE FUNCTION public.enforce_business_knowledge_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'draft'
           OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL
           OR NEW.submitted_by IS NOT NULL OR NEW.submitted_at IS NOT NULL
           OR NEW.rejected_by IS NOT NULL OR NEW.rejected_at IS NOT NULL
           OR NEW.superseded_at IS NOT NULL OR NEW.superseded_by IS NOT NULL
           OR NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL THEN
            RAISE EXCEPTION 'New knowledge versions must be clean drafts.';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.status = 'active'
       AND (NEW.approved_by IS NULL OR NEW.approved_at IS NULL) THEN
        RAISE EXCEPTION 'An active version requires approval metadata.';
    END IF;

    IF NEW.status = 'in_review'
       AND (NEW.submitted_by IS NULL OR NEW.submitted_at IS NULL) THEN
        RAISE EXCEPTION 'An in-review version requires submission metadata.';
    END IF;

    IF NEW.status = 'approved'
       AND (NEW.approved_by IS NULL OR NEW.approved_at IS NULL) THEN
        RAISE EXCEPTION 'An approved version requires approval metadata.';
    END IF;

    IF NEW.status = 'superseded'
       AND (NEW.superseded_by IS NULL OR NEW.superseded_at IS NULL) THEN
        RAISE EXCEPTION 'A superseded version requires publishing metadata.';
    END IF;

    IF NEW.status = 'archived'
       AND (NEW.archived_by IS NULL OR NEW.archived_at IS NULL) THEN
        RAISE EXCEPTION 'An archived version requires archive metadata.';
    END IF;

    IF auth.uid() IS NOT NULL THEN
        IF NEW.approved_by IS DISTINCT FROM OLD.approved_by
           AND NEW.approved_by IS NOT NULL
           AND NEW.approved_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The approving user must be authenticated.';
        END IF;
        IF NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
           AND NEW.submitted_by IS NOT NULL
           AND NEW.submitted_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The submitting user must be authenticated.';
        END IF;
        IF NEW.rejected_by IS DISTINCT FROM OLD.rejected_by
           AND NEW.rejected_by IS NOT NULL
           AND NEW.rejected_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The reviewing user must be authenticated.';
        END IF;
        IF NEW.archived_by IS DISTINCT FROM OLD.archived_by
           AND NEW.archived_by IS NOT NULL
           AND NEW.archived_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The archiving user must be authenticated.';
        END IF;
        IF NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
           AND NEW.superseded_by IS NOT NULL
           AND NEW.superseded_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The publishing user must be authenticated.';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

-- Enforce immutable version identity/content after submission and strict transitions.
CREATE OR REPLACE FUNCTION public.protect_business_knowledge_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.item_id IS DISTINCT FROM OLD.item_id
       OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.version_number IS DISTINCT FROM OLD.version_number
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Knowledge version identity fields cannot be changed.';
    END IF;

    IF OLD.status IN ('superseded', 'archived') THEN
        RAISE EXCEPTION 'Historical knowledge versions cannot be modified.';
    END IF;

    -- Content and provenance are editable only while the version is a draft.
    IF OLD.status <> 'draft' AND (
        NEW.content IS DISTINCT FROM OLD.content
        OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
        OR NEW.source_type IS DISTINCT FROM OLD.source_type
        OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
    ) THEN
        RAISE EXCEPTION 'Only draft knowledge content and source metadata can be edited.';
    END IF;

    IF OLD.status = 'draft' THEN
        IF NEW.status = 'draft' THEN
            IF NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.rejected_by IS DISTINCT FROM OLD.rejected_by
               OR NEW.rejected_at IS DISTINCT FROM OLD.rejected_at
               OR NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
               OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
                RAISE EXCEPTION 'Draft edits cannot alter lifecycle audit metadata.';
            END IF;
        ELSIF NEW.status = 'in_review' THEN
            IF NEW.submitted_by IS NULL OR NEW.submitted_at IS NULL
               OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL
               OR NEW.rejected_by IS NOT NULL OR NEW.rejected_at IS NOT NULL
               OR NEW.superseded_at IS NOT NULL OR NEW.superseded_by IS NOT NULL
               OR NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL THEN
                RAISE EXCEPTION 'Submitting a draft requires submission metadata only.';
            END IF;
        ELSIF NEW.status = 'archived' THEN
            IF NEW.archived_at IS NULL OR NEW.archived_by IS NULL
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
                RAISE EXCEPTION 'Archiving a draft requires archive metadata only.';
            END IF;
        ELSE
            RAISE EXCEPTION 'A draft must be submitted for review before approval.';
        END IF;

    ELSIF OLD.status = 'in_review' THEN
        IF NEW.status = 'in_review' THEN
            IF NEW.content IS DISTINCT FROM OLD.content
               OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
               OR NEW.source_type IS DISTINCT FROM OLD.source_type
               OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.rejected_by IS DISTINCT FROM OLD.rejected_by
               OR NEW.rejected_at IS DISTINCT FROM OLD.rejected_at
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
                RAISE EXCEPTION 'Submitted knowledge is locked during review.';
            END IF;
        ELSIF NEW.status = 'draft' THEN
            IF NEW.submitted_by IS NOT NULL OR NEW.submitted_at IS NOT NULL
               OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL
               OR NEW.rejected_by IS NULL OR NEW.rejected_at IS NULL
               OR NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL THEN
                RAISE EXCEPTION 'Returning a submission requires reviewer and return metadata.';
            END IF;
        ELSIF NEW.status = 'approved' THEN
            IF NEW.approved_by IS NULL OR NEW.approved_at IS NULL
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.rejected_by IS DISTINCT FROM OLD.rejected_by
               OR NEW.rejected_at IS DISTINCT FROM OLD.rejected_at
               OR NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL THEN
                RAISE EXCEPTION 'Approval must preserve submission history and add approval metadata.';
            END IF;
        ELSIF NEW.status = 'archived' THEN
            IF NEW.archived_at IS NULL OR NEW.archived_by IS NULL
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
                RAISE EXCEPTION 'Archiving in-review knowledge must preserve its review history.';
            END IF;
        ELSE
            RAISE EXCEPTION 'Invalid transition from in_review.';
        END IF;

    ELSIF OLD.status = 'approved' THEN
        IF NEW.status = 'active' THEN
            IF NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL THEN
                RAISE EXCEPTION 'Publishing must preserve review and approval metadata.';
            END IF;
        ELSIF NEW.status = 'archived' THEN
            IF NEW.archived_at IS NULL OR NEW.archived_by IS NULL
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
                RAISE EXCEPTION 'Archiving an approved version must preserve its review history.';
            END IF;
        ELSIF NEW.status = 'approved' THEN
            IF NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.rejected_by IS DISTINCT FROM OLD.rejected_by
               OR NEW.rejected_at IS DISTINCT FROM OLD.rejected_at
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
                RAISE EXCEPTION 'Approved version audit metadata is immutable.';
            END IF;
        ELSE
            RAISE EXCEPTION 'An approved version can only be published or archived.';
        END IF;

    ELSIF OLD.status = 'active' THEN
        IF NEW.status = 'superseded' THEN
            IF NEW.superseded_at IS NULL OR NEW.superseded_by IS NULL
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL THEN
                RAISE EXCEPTION 'Superseding must preserve review history and add publishing metadata.';
            END IF;
        ELSIF NEW.status = 'archived' THEN
            IF NEW.archived_at IS NULL OR NEW.archived_by IS NULL
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
               OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by THEN
                RAISE EXCEPTION 'Archiving an active version must preserve its review history.';
            END IF;
        ELSIF NEW.status = 'active' THEN
            IF NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
               OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
               OR NEW.rejected_by IS DISTINCT FROM OLD.rejected_by
               OR NEW.rejected_at IS DISTINCT FROM OLD.rejected_at
               OR NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
               OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
                RAISE EXCEPTION 'Active version audit metadata is immutable.';
            END IF;
        ELSE
            RAISE EXCEPTION 'An active version can only be superseded or archived.';
        END IF;
    ELSE
        RAISE EXCEPTION 'Unknown previous knowledge version status.';
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS business_knowledge_versions_approval_guard
    ON public.business_knowledge_versions;
CREATE TRIGGER business_knowledge_versions_approval_guard
    BEFORE INSERT OR UPDATE ON public.business_knowledge_versions
    FOR EACH ROW EXECUTE FUNCTION public.enforce_business_knowledge_approval();

DROP TRIGGER IF EXISTS business_knowledge_history_guard
    ON public.business_knowledge_versions;
CREATE TRIGGER business_knowledge_history_guard
    BEFORE UPDATE ON public.business_knowledge_versions
    FOR EACH ROW EXECUTE FUNCTION public.protect_business_knowledge_history();

-- Automatically log draft creation, including versions restored through the RPC.
CREATE OR REPLACE FUNCTION public.audit_business_knowledge_version_creation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    PERFORM public.record_business_knowledge_event(
        NEW.business_id, NEW.item_id, NEW.id, NEW.created_by,
        'draft_created', NULL, 'draft', NULL, '{}'::jsonb
    );
    RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS business_knowledge_version_creation_audit
    ON public.business_knowledge_versions;
CREATE TRIGGER business_knowledge_version_creation_audit
    AFTER INSERT ON public.business_knowledge_versions
    FOR EACH ROW EXECUTE FUNCTION public.audit_business_knowledge_version_creation();
REVOKE ALL ON FUNCTION public.audit_business_knowledge_version_creation()
    FROM PUBLIC, anon, authenticated, service_role;

-- Contributors can edit only their own drafts; owners/admins can edit any draft.
CREATE OR REPLACE FUNCTION public.update_business_knowledge_draft(
    p_version_id uuid, p_content text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v public.business_knowledge_versions%ROWTYPE;
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication is required.'; END IF;
    IF p_content IS NULL OR length(btrim(p_content)) = 0 THEN
        RAISE EXCEPTION 'Draft content cannot be empty.';
    END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF NOT public.has_business_role(v.business_id, ARRAY['owner','admin','agent']::text[])
       OR (v.created_by <> v_uid
           AND NOT public.has_business_role(v.business_id, ARRAY['owner','admin']::text[])) THEN
        RAISE EXCEPTION 'You cannot edit this knowledge draft.';
    END IF;
    IF v.status <> 'draft' THEN RAISE EXCEPTION 'Only drafts can be edited.'; END IF;
    UPDATE public.business_knowledge_versions SET content = p_content
    WHERE id = p_version_id AND business_id = v.business_id;
    RETURN p_version_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.submit_business_knowledge_for_review(p_version_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v public.business_knowledge_versions%ROWTYPE;
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication is required.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF NOT public.has_business_role(v.business_id, ARRAY['owner','admin','agent']::text[])
       OR (
           NOT public.has_business_role(v.business_id, ARRAY['owner','admin']::text[])
           AND v.created_by IS DISTINCT FROM v_uid
       ) THEN
        RAISE EXCEPTION 'You can only submit your own drafts unless you are an owner or admin.';
    END IF;
    IF v.status <> 'draft' THEN RAISE EXCEPTION 'Only drafts can be submitted.'; END IF;
    UPDATE public.business_knowledge_versions
    SET status = 'in_review',
        submitted_by = v_uid,
        submitted_at = now(),
        rejected_by = NULL,
        rejected_at = NULL,
        review_notes = NULL
    WHERE id = p_version_id;
    PERFORM public.record_business_knowledge_event(
        v.business_id, v.item_id, v.id, v_uid,
        'submitted_for_review', 'draft', 'in_review', NULL, '{}'::jsonb
    );
    RETURN p_version_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.return_business_knowledge_to_draft(
    p_version_id uuid, p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v public.business_knowledge_versions%ROWTYPE;
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication is required.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF NOT public.has_business_role(v.business_id, ARRAY['owner','admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;
    IF v.status <> 'in_review' THEN RAISE EXCEPTION 'Only in-review versions can be returned.'; END IF;
    UPDATE public.business_knowledge_versions
    SET status = 'draft',
        submitted_by = NULL,
        submitted_at = NULL,
        rejected_by = v_uid,
        rejected_at = now(),
        review_notes = p_notes
    WHERE id = p_version_id;
    PERFORM public.record_business_knowledge_event(
        v.business_id, v.item_id, v.id, v_uid,
        'returned_to_draft', 'in_review', 'draft', p_notes, '{}'::jsonb
    );
    RETURN p_version_id;
END;
$function$;

-- Approval is separate from publication; it does not displace the live version.
CREATE OR REPLACE FUNCTION public.approve_business_knowledge_version(p_version_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v public.business_knowledge_versions%ROWTYPE;
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication is required.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF NOT public.has_business_role(v.business_id, ARRAY['owner','admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;
    PERFORM 1 FROM public.business_knowledge_items
    WHERE id = v.item_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge item not found.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF v.status <> 'in_review' THEN RAISE EXCEPTION 'Only in-review versions can be approved.'; END IF;
    UPDATE public.business_knowledge_versions
    SET status = 'approved', approved_by = v_uid, approved_at = now()
    WHERE id = p_version_id;
    PERFORM public.record_business_knowledge_event(
        v.business_id, v.item_id, v.id, v_uid,
        'approved', 'in_review', 'approved', NULL, '{}'::jsonb
    );
    RETURN p_version_id;
END;
$function$;

-- Publish an approved version atomically and queue version-specific indexing.
CREATE OR REPLACE FUNCTION public.publish_business_knowledge_version(p_version_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v public.business_knowledge_versions%ROWTYPE;
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication is required.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF NOT public.has_business_role(v.business_id, ARRAY['owner','admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;
    PERFORM 1 FROM public.business_knowledge_items
    WHERE id = v.item_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge item not found.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF v.status <> 'approved' THEN RAISE EXCEPTION 'Only approved versions can be published.'; END IF;

    UPDATE public.business_knowledge_versions
    SET status = 'superseded', superseded_at = now(), superseded_by = v_uid
    WHERE item_id = v.item_id AND business_id = v.business_id AND status = 'active';

    UPDATE public.business_knowledge_versions
    SET status = 'active', index_status = 'pending', index_error = NULL
    WHERE id = p_version_id AND item_id = v.item_id AND business_id = v.business_id;

    PERFORM public.record_business_knowledge_event(
        v.business_id, v.item_id, v.id, v_uid,
        'published', 'approved', 'active', NULL, '{}'::jsonb
    );
    RETURN p_version_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.archive_business_knowledge_version(p_version_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v public.business_knowledge_versions%ROWTYPE;
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication is required.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF NOT public.has_business_role(v.business_id, ARRAY['owner','admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;
    PERFORM 1 FROM public.business_knowledge_items
    WHERE id = v.item_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge item not found.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge version not found.'; END IF;
    IF v.status NOT IN ('draft','in_review','approved','active') THEN
        RAISE EXCEPTION 'This version cannot be archived.';
    END IF;
    UPDATE public.business_knowledge_versions
    SET status = 'archived', archived_at = now(), archived_by = v_uid
    WHERE id = p_version_id;
    PERFORM public.record_business_knowledge_event(
        v.business_id, v.item_id, v.id, v_uid,
        'archived', v.status, 'archived', NULL, '{}'::jsonb
    );
    RETURN p_version_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.restore_business_knowledge_version(p_version_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v public.business_knowledge_versions%ROWTYPE;
    v_new_id uuid;
    v_next integer;
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication is required.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Source version not found.'; END IF;
    IF NOT public.has_business_role(v.business_id, ARRAY['owner','admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;
    PERFORM 1 FROM public.business_knowledge_items
    WHERE id = v.item_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Knowledge item not found.'; END IF;
    SELECT * INTO v FROM public.business_knowledge_versions
    WHERE id = p_version_id AND business_id = v.business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Source version not found.'; END IF;
    IF v.status NOT IN ('active','superseded','archived') THEN
        RAISE EXCEPTION 'Restore requires an active or historical version.';
    END IF;
    SELECT COALESCE(MAX(version_number), 0) + 1 INTO v_next
    FROM public.business_knowledge_versions
    WHERE item_id = v.item_id AND business_id = v.business_id;
    INSERT INTO public.business_knowledge_versions (
        item_id, business_id, version_number, content, status,
        source_document_id, source_type, effective_at, created_by
    ) VALUES (
        v.item_id, v.business_id, v_next, v.content, 'draft',
        v.source_document_id, v.source_type, NULL, v_uid
    ) RETURNING id INTO v_new_id;
    PERFORM public.record_business_knowledge_event(
        v.business_id, v.item_id, v_new_id, v_uid,
        'restored', NULL, 'draft', 'Restored from version ' || v.version_number,
        jsonb_build_object('restored_from_version_id', v.id)
    );
    RETURN v_new_id;
END;
$function$;

-- Only authenticated callers may invoke lifecycle RPCs.
REVOKE ALL ON FUNCTION public.update_business_knowledge_draft(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_business_knowledge_for_review(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.return_business_knowledge_to_draft(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.approve_business_knowledge_version(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.publish_business_knowledge_version(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_business_knowledge_version(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_business_knowledge_version(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_business_knowledge_draft(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_business_knowledge_for_review(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.return_business_knowledge_to_draft(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_business_knowledge_version(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.publish_business_knowledge_version(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_business_knowledge_version(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_business_knowledge_version(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.enforce_business_knowledge_approval()
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.protect_business_knowledge_history()
    FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
