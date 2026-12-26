-- Harden core business-table and function privileges.
-- RLS remains responsible for tenant and row-level authorization.

BEGIN;

-- 1. Remove anonymous access to core business tables.
REVOKE ALL ON TABLE
  public.business_documents,
  public.business_members,
  public.business_settings,
  public.businesses,
  public.profiles
FROM anon;

-- 2. Reset authenticated privileges.
REVOKE ALL ON TABLE
  public.business_documents,
  public.business_members,
  public.business_settings,
  public.businesses,
  public.profiles
FROM authenticated;

-- Document metadata: authenticated staff can read and register documents.
-- Processing updates are performed by the service-role client.
GRANT SELECT, INSERT
ON TABLE public.business_documents
TO authenticated;

-- Membership is read-only through the authenticated application.
GRANT SELECT
ON TABLE public.business_members
TO authenticated;

-- Business settings: read and update configuration fields.
GRANT SELECT
ON TABLE public.business_settings
TO authenticated;

GRANT UPDATE (
  assistant_name,
  greeting,
  tone,
  timezone,
  business_hours,
  escalation_phone
)
ON TABLE public.business_settings
TO authenticated;

-- Business creation and workspace lookup.
GRANT SELECT, INSERT
ON TABLE public.businesses
TO authenticated;

GRANT UPDATE (name, slug, industry)
ON TABLE public.businesses
TO authenticated;

-- Profiles: read and update permitted profile fields.
GRANT SELECT
ON TABLE public.profiles
TO authenticated;

GRANT UPDATE (full_name, avatar_url)
ON TABLE public.profiles
TO authenticated;

-- Preserve service-role access.
GRANT ALL ON TABLE
  public.business_documents,
  public.business_members,
  public.business_settings,
  public.businesses,
  public.profiles
TO service_role;

-- 3. Remove direct client execution of diagnostic and trigger functions.
REVOKE ALL ON FUNCTION public.debug_auth_context()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.handle_new_business()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.handle_new_user()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.prevent_business_owner_change()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.rls_auto_enable()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.set_updated_at()
FROM PUBLIC, anon, authenticated;

-- 4. Preserve authorization helpers used by RLS.
REVOKE ALL ON FUNCTION public.has_business_role(uuid, text[])
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.has_business_role(uuid, text[])
TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_business_member(uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_business_member(uuid)
TO authenticated, service_role;

-- 5. Restrict default privileges for future objects created by postgres.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;

-- Supabase-managed administrative-role defaults are managed separately.



COMMIT;
