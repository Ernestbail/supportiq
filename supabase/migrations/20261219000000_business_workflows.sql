
CREATE TABLE public.business_workflows (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL
        REFERENCES public.businesses(id) ON DELETE CASCADE,
    workflow_type text NOT NULL,
    name text NOT NULL,
    description text,
    enabled boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,

    CONSTRAINT business_workflows_type_check
        CHECK (workflow_type ~ '^[a-z][a-z0-9_]{1,49}$'),

    CONSTRAINT business_workflows_name_check
        CHECK (length(trim(name)) BETWEEN 1 AND 120),

    CONSTRAINT business_workflows_business_type_unique
        UNIQUE (business_id, workflow_type),

    CONSTRAINT business_workflows_id_business_unique
        UNIQUE (id, business_id)
);

CREATE TABLE public.business_workflow_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id uuid NOT NULL,
    business_id uuid NOT NULL,
    version_number integer NOT NULL,
    status text NOT NULL DEFAULT 'draft',
    configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    published_at timestamptz,

    CONSTRAINT business_workflow_versions_workflow_fk
        FOREIGN KEY (workflow_id, business_id)
        REFERENCES public.business_workflows(id, business_id)
        ON DELETE CASCADE,

    CONSTRAINT business_workflow_versions_number_check
        CHECK (version_number > 0),

    CONSTRAINT business_workflow_versions_status_check
        CHECK (status IN ('draft', 'active', 'archived')),

    CONSTRAINT business_workflow_versions_configuration_check
        CHECK (jsonb_typeof(configuration) = 'object'),

    CONSTRAINT business_workflow_versions_unique_number
        UNIQUE (workflow_id, version_number),

    CONSTRAINT business_workflow_versions_id_business_unique
        UNIQUE (id, business_id)
);

-- Only one active configuration per workflow.
CREATE UNIQUE INDEX business_workflow_one_active_version
ON public.business_workflow_versions (workflow_id)
WHERE status = 'active';

CREATE INDEX business_workflows_business_idx
ON public.business_workflows (business_id);

CREATE INDEX business_workflow_versions_business_idx
ON public.business_workflow_versions (business_id);

-- Enable tenant-aware row-level security.
ALTER TABLE public.business_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_workflow_versions ENABLE ROW LEVEL SECURITY;

-- Business members can read workflow definitions.
CREATE POLICY "Business members can view workflows"
ON public.business_workflows
FOR SELECT
TO authenticated
USING (public.is_business_member(business_id));

-- Only owners and admins can manage workflow definitions.
CREATE POLICY "Business admins can manage workflows"
ON public.business_workflows
FOR ALL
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

-- Business members can read workflow versions.
CREATE POLICY "Business members can view workflow versions"
ON public.business_workflow_versions
FOR SELECT
TO authenticated
USING (public.is_business_member(business_id));

-- Only owners and admins can manage workflow versions.
CREATE POLICY "Business admins can manage workflow versions"
ON public.business_workflow_versions
FOR ALL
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

REVOKE ALL ON public.business_workflows
FROM PUBLIC, anon;

REVOKE ALL ON public.business_workflow_versions
FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE, DELETE
ON public.business_workflows
TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
ON public.business_workflow_versions
TO authenticated;

GRANT ALL ON public.business_workflows
TO service_role;

GRANT ALL ON public.business_workflow_versions
TO service_role;
