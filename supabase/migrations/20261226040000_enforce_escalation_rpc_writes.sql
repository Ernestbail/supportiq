BEGIN;

-- Remove direct authenticated updates to escalation records.
DROP POLICY IF EXISTS
    "Business staff can update support escalations"
ON public.support_escalations;

-- Revoke table-level UPDATE privileges.
REVOKE UPDATE ON TABLE public.support_escalations
FROM PUBLIC, anon, authenticated;

-- Also revoke the original column-level UPDATE grants explicitly.
REVOKE UPDATE (
    status,
    assigned_to,
    resolved_at
)
ON TABLE public.support_escalations
FROM PUBLIC, anon, authenticated;

-- Preserve staff read access.
GRANT SELECT ON TABLE public.support_escalations
TO authenticated;

-- Preserve trusted server-side access.
GRANT ALL ON TABLE public.support_escalations
TO service_role;

COMMIT;
