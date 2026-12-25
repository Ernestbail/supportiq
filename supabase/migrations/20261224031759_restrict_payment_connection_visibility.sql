BEGIN;

DROP POLICY IF EXISTS "Business members can view payment connections"
ON public.business_payment_connections;

CREATE POLICY "Business admins can view payment connections"
ON public.business_payment_connections
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.business_members AS bm
        WHERE bm.business_id = business_payment_connections.business_id
          AND bm.user_id = (SELECT auth.uid())
          AND bm.role IN ('owner', 'admin')
    )
);

COMMIT;