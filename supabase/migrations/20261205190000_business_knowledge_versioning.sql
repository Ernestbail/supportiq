-- =========================================================
-- Business Knowledge Versioning
-- Stores independently versioned business facts.
-- =========================================================

CREATE TABLE public.business_knowledge_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
    item_key text NOT NULL,
    category text NOT NULL,
    title text NOT NULL,
    description text,
    created_by uuid REFERENCES auth.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT business_knowledge_items_key_check
        CHECK (length(trim(item_key)) > 0),

    CONSTRAINT business_knowledge_items_category_check
        CHECK (category IN (
            'service',
            'product',
            'pricing',
            'business_hours',
            'booking',
            'refund_policy',
            'cancellation_policy',
            'deposit_policy',
            'late_arrival_policy',
            'general_policy',
            'contact',
            'other'
        )),

    CONSTRAINT business_knowledge_items_title_check
        CHECK (length(trim(title)) > 0),

    CONSTRAINT business_knowledge_items_business_key_unique
        UNIQUE (business_id, item_key),

    CONSTRAINT business_knowledge_items_id_business_unique
        UNIQUE (id, business_id)
);

CREATE TABLE public.business_knowledge_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id uuid NOT NULL,
    business_id uuid NOT NULL,
    version_number integer NOT NULL,
    content text NOT NULL,
    status text NOT NULL DEFAULT 'draft',
    source_document_id uuid,
    source_type text NOT NULL DEFAULT 'manual',
    effective_at timestamptz,
    created_by uuid REFERENCES auth.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    approved_by uuid REFERENCES auth.users(id),
    approved_at timestamptz,
    superseded_at timestamptz,

    CONSTRAINT business_knowledge_versions_item_business_fk
        FOREIGN KEY (item_id, business_id)
        REFERENCES public.business_knowledge_items(id, business_id)
        ON DELETE CASCADE,

    CONSTRAINT business_knowledge_versions_number_check
        CHECK (version_number > 0),

    CONSTRAINT business_knowledge_versions_status_check
        CHECK (status IN ('draft', 'active', 'superseded', 'archived')),

    CONSTRAINT business_knowledge_versions_source_type_check
        CHECK (source_type IN ('manual', 'uploaded_document', 'imported')),

    CONSTRAINT business_knowledge_versions_content_check
        CHECK (length(trim(content)) > 0),

    CONSTRAINT business_knowledge_versions_item_number_unique
        UNIQUE (item_id, version_number),

    CONSTRAINT business_knowledge_versions_id_business_unique
        UNIQUE (id, business_id)
);

-- =========================================================
-- Indexes and version safeguards
-- =========================================================

CREATE INDEX business_knowledge_items_business_idx
    ON public.business_knowledge_items (business_id);

CREATE INDEX business_knowledge_versions_business_idx
    ON public.business_knowledge_versions (business_id);

CREATE INDEX business_knowledge_versions_item_idx
    ON public.business_knowledge_versions (item_id);

CREATE INDEX business_knowledge_versions_source_document_idx
    ON public.business_knowledge_versions (source_document_id);

-- Only one active version is allowed for each knowledge item.
CREATE UNIQUE INDEX business_knowledge_versions_one_active_idx
    ON public.business_knowledge_versions (item_id)
    WHERE status = 'active';

-- Keep updated_at accurate when a knowledge item changes.
CREATE TRIGGER business_knowledge_items_updated_at
    BEFORE UPDATE ON public.business_knowledge_items
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- =========================================================
-- Row Level Security
-- =========================================================

ALTER TABLE public.business_knowledge_items
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.business_knowledge_versions
    ENABLE ROW LEVEL SECURITY;

-- Members can read knowledge belonging to their business.
CREATE POLICY "Members can view business knowledge items"
    ON public.business_knowledge_items
    FOR SELECT
    TO authenticated
    USING (
        public.is_business_member(business_id)
    );

CREATE POLICY "Members can view business knowledge versions"
    ON public.business_knowledge_versions
    FOR SELECT
    TO authenticated
    USING (
        public.is_business_member(business_id)
    );

-- Only owners and admins can create knowledge items.
CREATE POLICY "Owners and admins can create knowledge items"
    ON public.business_knowledge_items
    FOR INSERT
    TO authenticated
    WITH CHECK (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin']::text[]
        )
    );

-- Only owners and admins can update knowledge items.
CREATE POLICY "Owners and admins can update knowledge items"
    ON public.business_knowledge_items
    FOR UPDATE
    TO authenticated
    USING (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin']::text[]
        )
    )
    WITH CHECK (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin']::text[]
        )
    );

-- Only owners and admins can create versions.
CREATE POLICY "Owners and admins can create knowledge versions"
    ON public.business_knowledge_versions
    FOR INSERT
    TO authenticated
    WITH CHECK (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin']::text[]
        )
    );

-- Only owners and admins can update versions.
CREATE POLICY "Owners and admins can update knowledge versions"
    ON public.business_knowledge_versions
    FOR UPDATE
    TO authenticated
    USING (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin']::text[]
        )
    )
    WITH CHECK (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin']::text[]
        )
    );

-- No DELETE policies: preserve the version history.

-- =========================================================
-- Ensure source documents belong to the same business
-- =========================================================

CREATE UNIQUE INDEX business_documents_id_business_unique
    ON public.business_documents (id, business_id);

ALTER TABLE public.business_knowledge_versions
    ADD CONSTRAINT business_knowledge_versions_source_business_fk
    FOREIGN KEY (source_document_id, business_id)
REFERENCES public.business_documents (id, business_id)
ON DELETE SET NULL (source_document_id);

-- =========================================================
-- Approval requirements
-- =========================================================

ALTER TABLE public.business_knowledge_versions
    ADD CONSTRAINT business_knowledge_versions_active_approval_check
    CHECK (
        status <> 'active'
        OR (
            approved_by IS NOT NULL
            AND approved_at IS NOT NULL
        )
    );

CREATE OR REPLACE FUNCTION public.enforce_business_knowledge_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.status = 'active' THEN
        IF NEW.approved_by IS NULL OR NEW.approved_at IS NULL THEN
            RAISE EXCEPTION 'An active knowledge version requires approval.';
        END IF;

        IF auth.uid() IS NOT NULL THEN
            IF TG_OP = 'INSERT' THEN
                IF NEW.approved_by IS DISTINCT FROM auth.uid() THEN
                    RAISE EXCEPTION 'The approving user must be the authenticated user.';
                END IF;
            ELSE
                IF (
                    OLD.status IS DISTINCT FROM NEW.status
                    OR OLD.approved_by IS DISTINCT FROM NEW.approved_by
                    OR OLD.approved_at IS DISTINCT FROM NEW.approved_at
                ) AND NEW.approved_by IS DISTINCT FROM auth.uid() THEN
                    RAISE EXCEPTION 'The approving user must be the authenticated user.';
                END IF;
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER business_knowledge_versions_approval_guard
    BEFORE INSERT OR UPDATE
    ON public.business_knowledge_versions
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_business_knowledge_approval();

-- =========================================================
-- Explicit table permissions
-- =========================================================

REVOKE ALL ON TABLE public.business_knowledge_items FROM anon, authenticated;
REVOKE ALL ON TABLE public.business_knowledge_versions FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.business_knowledge_items
    TO authenticated;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.business_knowledge_versions
    TO authenticated;

GRANT ALL
    ON TABLE public.business_knowledge_items
    TO service_role;

GRANT ALL
    ON TABLE public.business_knowledge_versions
    TO service_role;

GRANT EXECUTE
    ON FUNCTION public.enforce_business_knowledge_approval()
    TO authenticated, service_role;

-- =========================================================
-- Protect approved and historical knowledge versions
-- =========================================================

CREATE OR REPLACE FUNCTION public.protect_business_knowledge_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF OLD.status IN ('active', 'superseded', 'archived') THEN

        IF NEW.item_id IS DISTINCT FROM OLD.item_id
            OR NEW.business_id IS DISTINCT FROM OLD.business_id
            OR NEW.version_number IS DISTINCT FROM OLD.version_number
            OR NEW.content IS DISTINCT FROM OLD.content
            OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
            OR NEW.source_type IS DISTINCT FROM OLD.source_type
            OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
            OR NEW.created_by IS DISTINCT FROM OLD.created_by
            OR NEW.created_at IS DISTINCT FROM OLD.created_at
            OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
            OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
        THEN
            RAISE EXCEPTION
                'Approved or historical knowledge content cannot be edited. Create a new version instead.';
        END IF;

    END IF;

    IF OLD.status IN ('superseded', 'archived')
        AND NEW.status IS DISTINCT FROM OLD.status
    THEN
        RAISE EXCEPTION
            'Superseded or archived versions cannot be reactivated or changed.';
    END IF;

    IF OLD.status = 'active'
        AND NEW.status NOT IN ('active', 'superseded', 'archived')
    THEN
        RAISE EXCEPTION
            'An active version can only remain active, be superseded, or be archived.';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER business_knowledge_history_guard
    BEFORE UPDATE
    ON public.business_knowledge_versions
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_business_knowledge_history();

GRANT EXECUTE
    ON FUNCTION public.protect_business_knowledge_history()
    TO authenticated, service_role;


-- =========================================================
-- Knowledge lifecycle: audit, approval, archive and restore
-- =========================================================

-- Audit fields
ALTER TABLE public.business_knowledge_versions
    ADD COLUMN superseded_by uuid REFERENCES auth.users(id),
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN archived_by uuid REFERENCES auth.users(id);

-- =========================================================
-- Restrict status transitions to controlled database functions
-- =========================================================

CREATE OR REPLACE FUNCTION public.enforce_business_knowledge_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'active' AND current_user <> 'postgres' THEN
            RAISE EXCEPTION 'Use the approval operation to activate knowledge.';
        END IF;
    ELSE
        IF NEW.status IS DISTINCT FROM OLD.status
           AND current_user <> 'postgres' THEN
            RAISE EXCEPTION 'Use a controlled knowledge lifecycle operation.';
        END IF;
    END IF;

    IF NEW.status = 'active' THEN
        IF NEW.approved_by IS NULL OR NEW.approved_at IS NULL THEN
            RAISE EXCEPTION 'An active version requires approval.';
        END IF;

        IF auth.uid() IS NOT NULL
           AND NEW.approved_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The approving user must be authenticated.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- =========================================================
-- Approval and superseding in one transaction
-- =========================================================

CREATE OR REPLACE FUNCTION public.approve_business_knowledge_version(
    p_version_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_version public.business_knowledge_versions%ROWTYPE;
    v_user_id uuid;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.';
    END IF;

    SELECT *
    INTO v_version
    FROM public.business_knowledge_versions
    WHERE id = p_version_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Knowledge version not found.';
    END IF;

    IF NOT public.has_business_role(
        v_version.business_id,
        ARRAY['owner', 'admin']::text[]
    ) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;

    IF v_version.status <> 'draft' THEN
        RAISE EXCEPTION 'Only draft versions can be approved.';
    END IF;

    -- Serialize approvals for this knowledge item.
    PERFORM 1
    FROM public.business_knowledge_items
    WHERE id = v_version.item_id
      AND business_id = v_version.business_id
    FOR UPDATE;

    -- Supersede the previous active version.
    UPDATE public.business_knowledge_versions
    SET status = 'superseded',
        superseded_at = now(),
        superseded_by = v_user_id
    WHERE item_id = v_version.item_id
      AND status = 'active';

    -- Activate the newly approved version.
    UPDATE public.business_knowledge_versions
    SET status = 'active',
        approved_by = v_user_id,
        approved_at = now()
    WHERE id = p_version_id;

    RETURN p_version_id;
END;
$$;

-- =========================================================
-- Archive a draft or active version
-- =========================================================

CREATE OR REPLACE FUNCTION public.archive_business_knowledge_version(
    p_version_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_version public.business_knowledge_versions%ROWTYPE;
    v_user_id uuid;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.';
    END IF;

    SELECT *
    INTO v_version
    FROM public.business_knowledge_versions
    WHERE id = p_version_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Knowledge version not found.';
    END IF;

    IF NOT public.has_business_role(
        v_version.business_id,
        ARRAY['owner', 'admin']::text[]
    ) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;

    IF v_version.status NOT IN ('draft', 'active') THEN
        RAISE EXCEPTION 'Only draft or active versions can be archived.';
    END IF;

    PERFORM 1
    FROM public.business_knowledge_items
    WHERE id = v_version.item_id
      AND business_id = v_version.business_id
    FOR UPDATE;

    UPDATE public.business_knowledge_versions
    SET status = 'archived',
        archived_at = now(),
        archived_by = v_user_id
    WHERE id = p_version_id;

    RETURN p_version_id;
END;
$$;

-- =========================================================
-- Restore historical content as a NEW draft
-- =========================================================

CREATE OR REPLACE FUNCTION public.restore_business_knowledge_version(
    p_version_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_source public.business_knowledge_versions%ROWTYPE;
    v_new_version_id uuid;
    v_next_version integer;
    v_user_id uuid;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.';
    END IF;

    SELECT *
    INTO v_source
    FROM public.business_knowledge_versions
    WHERE id = p_version_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Source version not found.';
    END IF;

    IF NOT public.has_business_role(
        v_source.business_id,
        ARRAY['owner', 'admin']::text[]
    ) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;

    IF v_source.status = 'draft' THEN
        RAISE EXCEPTION 'Restore requires an approved or historical version.';
    END IF;

    PERFORM 1
    FROM public.business_knowledge_items
    WHERE id = v_source.item_id
      AND business_id = v_source.business_id
    FOR UPDATE;

    SELECT COALESCE(MAX(version_number), 0) + 1
    INTO v_next_version
    FROM public.business_knowledge_versions
    WHERE item_id = v_source.item_id;

    INSERT INTO public.business_knowledge_versions (
        item_id,
        business_id,
        version_number,
        content,
        status,
        source_document_id,
        source_type,
        effective_at,
        created_by
    )
    VALUES (
        v_source.item_id,
        v_source.business_id,
        v_next_version,
        v_source.content,
        'draft',
        v_source.source_document_id,
        v_source.source_type,
        NULL,
        v_user_id
    )
    RETURNING id INTO v_new_version_id;

    RETURN v_new_version_id;
END;
$$;

-- =========================================================
-- Restrict execution of lifecycle operations
-- =========================================================

REVOKE ALL ON FUNCTION
    public.approve_business_knowledge_version(uuid)
    FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION
    public.archive_business_knowledge_version(uuid)
    FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION
    public.restore_business_knowledge_version(uuid)
    FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
    public.approve_business_knowledge_version(uuid)
    TO authenticated;

GRANT EXECUTE ON FUNCTION
    public.archive_business_knowledge_version(uuid)
    TO authenticated;

GRANT EXECUTE ON FUNCTION
    public.restore_business_knowledge_version(uuid)
    TO authenticated;


-- =========================================================
-- FINAL SECURITY AND VERSION HISTORY CORRECTIONS
-- =========================================================

-- Authenticated users may create drafts, but cannot directly
-- update knowledge versions. Lifecycle functions perform changes.

DROP POLICY IF EXISTS
    "Owners and admins can update knowledge versions"
    ON public.business_knowledge_versions;

DROP POLICY IF EXISTS
    "Owners and admins can create knowledge versions"
    ON public.business_knowledge_versions;

CREATE POLICY "Owners and admins can create knowledge versions"
    ON public.business_knowledge_versions
    FOR INSERT
    TO authenticated
    WITH CHECK (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin']::text[]
        )
        AND status = 'draft'
        AND created_by = (SELECT auth.uid())
    );

REVOKE UPDATE
    ON TABLE public.business_knowledge_versions
    FROM authenticated;

GRANT SELECT, INSERT
    ON TABLE public.business_knowledge_versions
    TO authenticated;


-- =========================================================
-- Approval guard: only drafts may be inserted directly
-- =========================================================

CREATE OR REPLACE FUNCTION public.enforce_business_knowledge_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' AND NEW.status <> 'draft' THEN
        RAISE EXCEPTION 'New knowledge versions must begin as drafts.';
    END IF;

    IF NEW.status = 'active' THEN
        IF NEW.approved_by IS NULL OR NEW.approved_at IS NULL THEN
            RAISE EXCEPTION 'An active version requires approval.';
        END IF;

        IF auth.uid() IS NOT NULL
           AND NEW.approved_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The approving user must be authenticated.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;


-- =========================================================
-- Protect approved and historical version content and audit
-- =========================================================

CREATE OR REPLACE FUNCTION public.protect_business_knowledge_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    -- Historical versions are permanently immutable.
    IF OLD.status IN ('superseded', 'archived') THEN
        RAISE EXCEPTION
            'Historical knowledge versions cannot be modified.';
    END IF;

    -- Once active, the knowledge content and approval record
    -- cannot be edited.
    IF OLD.status = 'active' THEN
        IF NEW.item_id IS DISTINCT FROM OLD.item_id
           OR NEW.business_id IS DISTINCT FROM OLD.business_id
           OR NEW.version_number IS DISTINCT FROM OLD.version_number
           OR NEW.content IS DISTINCT FROM OLD.content
           OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
           OR NEW.source_type IS DISTINCT FROM OLD.source_type
           OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
           OR NEW.created_by IS DISTINCT FROM OLD.created_by
           OR NEW.created_at IS DISTINCT FROM OLD.created_at
           OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
           OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
        THEN
            RAISE EXCEPTION
                'Approved knowledge content cannot be edited. Create a new version.';
        END IF;

        IF NEW.status = 'superseded' THEN
            IF OLD.superseded_at IS NOT NULL
               OR OLD.superseded_by IS NOT NULL
               OR NEW.superseded_at IS NULL
               OR NEW.superseded_by IS NULL
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
            THEN
                RAISE EXCEPTION
                    'Superseding requires valid audit information.';
            END IF;

        ELSIF NEW.status = 'archived' THEN
            IF OLD.archived_at IS NOT NULL
               OR OLD.archived_by IS NOT NULL
               OR NEW.archived_at IS NULL
               OR NEW.archived_by IS NULL
               OR NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
               OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
            THEN
                RAISE EXCEPTION
                    'Archiving requires valid audit information.';
            END IF;

        ELSIF NEW.status = 'active' THEN
            IF NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
               OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
            THEN
                RAISE EXCEPTION
                    'Active version audit information cannot be changed.';
            END IF;

        ELSE
            RAISE EXCEPTION
                'An active version can only remain active, be superseded, or be archived.';
        END IF;

    -- Drafts may be activated through approval or archived.
    ELSIF OLD.status = 'draft' THEN
        IF NEW.status = 'active' THEN
            IF NEW.approved_by IS NULL
               OR NEW.approved_at IS NULL
               OR NEW.superseded_at IS NOT NULL
               OR NEW.superseded_by IS NOT NULL
               OR NEW.archived_at IS NOT NULL
               OR NEW.archived_by IS NOT NULL
            THEN
                RAISE EXCEPTION
                    'Draft activation requires valid approval information.';
            END IF;

        ELSIF NEW.status = 'archived' THEN
            IF NEW.archived_at IS NULL
               OR NEW.archived_by IS NULL
               OR NEW.superseded_at IS NOT NULL
               OR NEW.superseded_by IS NOT NULL
            THEN
                RAISE EXCEPTION
                    'Draft archiving requires valid audit information.';
            END IF;

        ELSIF NEW.status <> 'draft' THEN
            RAISE EXCEPTION
                'Invalid knowledge version status transition.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;


-- Trigger functions are invoked by database triggers, not directly
-- by authenticated application users.

REVOKE ALL ON FUNCTION
    public.enforce_business_knowledge_approval()
    FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION
    public.protect_business_knowledge_history()
    FROM PUBLIC, anon, authenticated, service_role;
-- =========================================================
-- FINAL CONSOLIDATED SECURITY HARDENING
-- Apply only on a fresh local test database before deployment.
-- =========================================================

-- Knowledge item creator identity must be recorded.
ALTER TABLE public.business_knowledge_items
    ALTER COLUMN created_by SET NOT NULL;

-- Restrict item creation to the authenticated creator.
DROP POLICY IF EXISTS "Owners and admins can create knowledge items"
    ON public.business_knowledge_items;

CREATE POLICY "Owners and admins can create knowledge items"
    ON public.business_knowledge_items
    FOR INSERT
    TO authenticated
    WITH CHECK (
        public.has_business_role(business_id, ARRAY['owner', 'admin']::text[])
        AND created_by = (SELECT auth.uid())
    );

-- Owners/admins may edit descriptive metadata, but not item identity,
-- tenant ownership, creator identity, or timestamps directly.
REVOKE UPDATE ON TABLE public.business_knowledge_items FROM authenticated;
REVOKE UPDATE (
    id, business_id, item_key, category, title, description,
    created_by, created_at, updated_at
) ON TABLE public.business_knowledge_items FROM authenticated;
GRANT UPDATE (category, title, description)
    ON TABLE public.business_knowledge_items TO authenticated;

-- Keep row-level owner/admin restriction for the allowed metadata columns.
DROP POLICY IF EXISTS "Owners and admins can update knowledge items"
    ON public.business_knowledge_items;

CREATE POLICY "Owners and admins can update knowledge items"
    ON public.business_knowledge_items
    FOR UPDATE
    TO authenticated
    USING (
        public.has_business_role(business_id, ARRAY['owner', 'admin']::text[])
    )
    WITH CHECK (
        public.has_business_role(business_id, ARRAY['owner', 'admin']::text[])
    );

-- All version records must have an identifiable creator.
ALTER TABLE public.business_knowledge_versions
    ALTER COLUMN created_by SET NOT NULL;

-- Authenticated users may insert drafts only. Lifecycle changes are performed
-- by the SECURITY DEFINER lifecycle functions below.
DROP POLICY IF EXISTS "Owners and admins can update knowledge versions"
    ON public.business_knowledge_versions;
DROP POLICY IF EXISTS "Owners and admins can create knowledge versions"
    ON public.business_knowledge_versions;

CREATE POLICY "Owners and admins can create knowledge versions"
    ON public.business_knowledge_versions
    FOR INSERT
    TO authenticated
    WITH CHECK (
        public.has_business_role(business_id, ARRAY['owner', 'admin']::text[])
        AND status = 'draft'
        AND created_by = (SELECT auth.uid())
    );

REVOKE UPDATE ON TABLE public.business_knowledge_versions FROM authenticated;
REVOKE UPDATE (
    id, item_id, business_id, version_number, content, status,
    source_document_id, source_type, effective_at, created_by, created_at,
    approved_by, approved_at, superseded_at, superseded_by, archived_at, archived_by
) ON TABLE public.business_knowledge_versions FROM authenticated;
GRANT SELECT, INSERT
    ON TABLE public.business_knowledge_versions TO authenticated;

-- Approval guard: versions are inserted as clean drafts; activation requires
-- approval metadata matching the authenticated approver when present.
CREATE OR REPLACE FUNCTION public.enforce_business_knowledge_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'draft' THEN
            RAISE EXCEPTION 'New knowledge versions must begin as drafts.';
        END IF;

        IF NEW.approved_by IS NOT NULL
           OR NEW.approved_at IS NOT NULL
           OR NEW.superseded_at IS NOT NULL
           OR NEW.superseded_by IS NOT NULL
           OR NEW.archived_at IS NOT NULL
           OR NEW.archived_by IS NOT NULL THEN
            RAISE EXCEPTION 'New draft versions cannot contain lifecycle audit data.';
        END IF;
    END IF;

    IF NEW.status = 'active' THEN
        IF NEW.approved_by IS NULL OR NEW.approved_at IS NULL THEN
            RAISE EXCEPTION 'An active version requires approval.';
        END IF;

        IF auth.uid() IS NOT NULL
           AND NEW.approved_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The approving user must be the authenticated user.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- Enforce immutable identity for every version, clean draft metadata,
-- immutable approved content, and valid one-way lifecycle transitions.
CREATE OR REPLACE FUNCTION public.protect_business_knowledge_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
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

    IF OLD.status = 'active' THEN
        IF NEW.content IS DISTINCT FROM OLD.content
           OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
           OR NEW.source_type IS DISTINCT FROM OLD.source_type
           OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
           OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
           OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
            RAISE EXCEPTION 'Approved knowledge content cannot be edited. Create a new version.';
        END IF;

        IF NEW.status = 'active' THEN
            IF NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
               OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
                RAISE EXCEPTION 'Active version audit information cannot be changed.';
            END IF;
        ELSIF NEW.status = 'superseded' THEN
            IF OLD.superseded_at IS NOT NULL
               OR OLD.superseded_by IS NOT NULL
               OR NEW.superseded_at IS NULL
               OR NEW.superseded_by IS NULL
               OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
               OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
                RAISE EXCEPTION 'Superseding requires valid audit information.';
            END IF;
            IF auth.uid() IS NOT NULL
               AND NEW.superseded_by IS DISTINCT FROM auth.uid() THEN
                RAISE EXCEPTION 'The superseding user must be authenticated.';
            END IF;
        ELSIF NEW.status = 'archived' THEN
            IF OLD.archived_at IS NOT NULL
               OR OLD.archived_by IS NOT NULL
               OR NEW.archived_at IS NULL
               OR NEW.archived_by IS NULL
               OR NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
               OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by THEN
                RAISE EXCEPTION 'Archiving requires valid audit information.';
            END IF;
            IF auth.uid() IS NOT NULL
               AND NEW.archived_by IS DISTINCT FROM auth.uid() THEN
                RAISE EXCEPTION 'The archiving user must be authenticated.';
            END IF;
        ELSE
            RAISE EXCEPTION 'An active version can only remain active, be superseded, or be archived.';
        END IF;

    ELSIF OLD.status = 'draft' THEN
        IF NEW.status = 'draft' THEN
            IF NEW.approved_by IS NOT NULL
               OR NEW.approved_at IS NOT NULL
               OR NEW.superseded_at IS NOT NULL
               OR NEW.superseded_by IS NOT NULL
               OR NEW.archived_at IS NOT NULL
               OR NEW.archived_by IS NOT NULL THEN
                RAISE EXCEPTION 'Draft versions cannot contain lifecycle audit data.';
            END IF;
        ELSIF NEW.status = 'active' THEN
            IF NEW.content IS DISTINCT FROM OLD.content
               OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
               OR NEW.source_type IS DISTINCT FROM OLD.source_type
               OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
               OR NEW.approved_by IS NULL
               OR NEW.approved_at IS NULL
               OR NEW.superseded_at IS NOT NULL
               OR NEW.superseded_by IS NOT NULL
               OR NEW.archived_at IS NOT NULL
               OR NEW.archived_by IS NOT NULL THEN
                RAISE EXCEPTION 'Draft activation requires approval without changing its content.';
            END IF;
            IF auth.uid() IS NOT NULL
               AND NEW.approved_by IS DISTINCT FROM auth.uid() THEN
                RAISE EXCEPTION 'The approving user must be authenticated.';
            END IF;
        ELSIF NEW.status = 'archived' THEN
            IF NEW.content IS DISTINCT FROM OLD.content
               OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
               OR NEW.source_type IS DISTINCT FROM OLD.source_type
               OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
               OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
               OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
               OR NEW.archived_at IS NULL
               OR NEW.archived_by IS NULL
               OR NEW.superseded_at IS NOT NULL
               OR NEW.superseded_by IS NOT NULL THEN
                RAISE EXCEPTION 'Draft archiving requires valid audit information without changing its content.';
            END IF;
            IF auth.uid() IS NOT NULL
               AND NEW.archived_by IS DISTINCT FROM auth.uid() THEN
                RAISE EXCEPTION 'The archiving user must be authenticated.';
            END IF;
        ELSE
            RAISE EXCEPTION 'Invalid knowledge version status transition.';
        END IF;
    ELSE
        RAISE EXCEPTION 'Unknown previous knowledge version status.';
    END IF;

    RETURN NEW;
END;
$$;

-- Approval: require a real item row, serialize changes for that item, and
-- scope superseding to both item and tenant.
CREATE OR REPLACE FUNCTION public.approve_business_knowledge_version(
    p_version_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_version public.business_knowledge_versions%ROWTYPE;
    v_user_id uuid;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.';
    END IF;

    SELECT * INTO v_version
    FROM public.business_knowledge_versions
    WHERE id = p_version_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Knowledge version not found.';
    END IF;

    IF NOT public.has_business_role(v_version.business_id, ARRAY['owner', 'admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;

    IF v_version.status <> 'draft' THEN
        RAISE EXCEPTION 'Only draft versions can be approved.';
    END IF;

    PERFORM 1
    FROM public.business_knowledge_items
    WHERE id = v_version.item_id
      AND business_id = v_version.business_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Knowledge item not found.';
    END IF;

    UPDATE public.business_knowledge_versions
    SET status = 'superseded',
        superseded_at = now(),
        superseded_by = v_user_id
    WHERE item_id = v_version.item_id
      AND business_id = v_version.business_id
      AND status = 'active';

    UPDATE public.business_knowledge_versions
    SET status = 'active',
        approved_by = v_user_id,
        approved_at = now()
    WHERE id = p_version_id
      AND item_id = v_version.item_id
      AND business_id = v_version.business_id;

    RETURN p_version_id;
END;
$$;

-- Archive: verify the associated item still exists and is locked.
CREATE OR REPLACE FUNCTION public.archive_business_knowledge_version(
    p_version_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_version public.business_knowledge_versions%ROWTYPE;
    v_user_id uuid;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.';
    END IF;

    SELECT * INTO v_version
    FROM public.business_knowledge_versions
    WHERE id = p_version_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Knowledge version not found.';
    END IF;

    IF NOT public.has_business_role(v_version.business_id, ARRAY['owner', 'admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;

    IF v_version.status NOT IN ('draft', 'active') THEN
        RAISE EXCEPTION 'Only draft or active versions can be archived.';
    END IF;

    PERFORM 1
    FROM public.business_knowledge_items
    WHERE id = v_version.item_id
      AND business_id = v_version.business_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Knowledge item not found.';
    END IF;

    UPDATE public.business_knowledge_versions
    SET status = 'archived',
        archived_at = now(),
        archived_by = v_user_id
    WHERE id = p_version_id
      AND item_id = v_version.item_id
      AND business_id = v_version.business_id;

    RETURN p_version_id;
END;
$$;

-- Restore historical content as a new draft, with tenant-scoped numbering.
CREATE OR REPLACE FUNCTION public.restore_business_knowledge_version(
    p_version_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_source public.business_knowledge_versions%ROWTYPE;
    v_new_version_id uuid;
    v_next_version integer;
    v_user_id uuid;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.';
    END IF;

    SELECT * INTO v_source
    FROM public.business_knowledge_versions
    WHERE id = p_version_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Source version not found.';
    END IF;

    IF NOT public.has_business_role(v_source.business_id, ARRAY['owner', 'admin']::text[]) THEN
        RAISE EXCEPTION 'Owner or admin permission is required.';
    END IF;

    IF v_source.status NOT IN ('active', 'superseded', 'archived') THEN
        RAISE EXCEPTION 'Restore requires an approved or historical version.';
    END IF;

    PERFORM 1
    FROM public.business_knowledge_items
    WHERE id = v_source.item_id
      AND business_id = v_source.business_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Knowledge item not found.';
    END IF;

    SELECT COALESCE(MAX(version_number), 0) + 1
    INTO v_next_version
    FROM public.business_knowledge_versions
    WHERE item_id = v_source.item_id
      AND business_id = v_source.business_id;

    INSERT INTO public.business_knowledge_versions (
        item_id, business_id, version_number, content, status,
        source_document_id, source_type, effective_at, created_by
    )
    VALUES (
        v_source.item_id, v_source.business_id, v_next_version,
        v_source.content, 'draft', v_source.source_document_id,
        v_source.source_type, NULL, v_user_id
    )
    RETURNING id INTO v_new_version_id;

    RETURN v_new_version_id;
END;
$$;

-- Keep lifecycle RPCs callable only by authenticated clients.
REVOKE ALL ON FUNCTION public.approve_business_knowledge_version(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_business_knowledge_version(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_business_knowledge_version(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_business_knowledge_version(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_business_knowledge_version(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_business_knowledge_version(uuid) TO authenticated;

-- Trigger functions are called by their triggers, not directly by clients.
REVOKE ALL ON FUNCTION public.enforce_business_knowledge_approval()
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.protect_business_knowledge_history()
    FROM PUBLIC, anon, authenticated, service_role;
