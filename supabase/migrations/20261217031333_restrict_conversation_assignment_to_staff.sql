-- Check that an assignee is an owner, admin, or agent
-- in the same business, without directly querying membership
-- from the RLS policy.

CREATE OR REPLACE FUNCTION public.is_business_staff_assignee(
    target_business_id uuid,
    target_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        public.has_business_role(
            target_business_id,
            ARRAY['owner', 'admin', 'agent']::text[]
        )
        AND EXISTS (
            SELECT 1
            FROM public.business_members AS bm
            WHERE bm.business_id = target_business_id
              AND bm.user_id = target_user_id
              AND bm.role IN ('owner', 'admin', 'agent')
        );
$$;

REVOKE ALL ON FUNCTION public.is_business_staff_assignee(uuid, uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_business_staff_assignee(uuid, uuid)
TO authenticated;

DROP POLICY IF EXISTS
    "Conversation assignments must target staff"
ON public.conversations;

CREATE POLICY "Conversation assignments must target staff"
ON public.conversations
AS RESTRICTIVE
FOR UPDATE
TO authenticated
USING (true)
WITH CHECK (
    assigned_to IS NULL
    OR public.is_business_staff_assignee(
        business_id,
        assigned_to
    )
);
