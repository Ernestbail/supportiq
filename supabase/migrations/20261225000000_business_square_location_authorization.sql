BEGIN;

-- Explicit authorization of Square locations for each SupportIQ business.
-- Locations are never automatically authorized merely because Square returns them.

CREATE TABLE public.business_square_locations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    business_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    provider text NOT NULL DEFAULT 'square'
        CHECK (provider = 'square'),

    square_location_id text NOT NULL
        CHECK (btrim(square_location_id) <> ''),

    location_name text NOT NULL
        CHECK (btrim(location_name) <> ''),

    is_active boolean NOT NULL DEFAULT true,
    deactivated_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT business_square_locations_connection_fk
        FOREIGN KEY (business_id, connection_id, provider)
        REFERENCES public.business_payment_connections
            (business_id, id, provider)
        ON DELETE CASCADE,

    CONSTRAINT business_square_locations_unique
        UNIQUE (connection_id, square_location_id),

    CONSTRAINT business_square_locations_deactivation_check
        CHECK (
            (is_active AND deactivated_at IS NULL)
            OR
            (NOT is_active AND deactivated_at IS NOT NULL)
        )
);

COMMENT ON TABLE public.business_square_locations IS
    'Explicitly authorized Square locations belonging to a SupportIQ business and payment connection.';

COMMENT ON COLUMN public.business_square_locations.is_active IS
    'Only active mappings may authorize payment retrieval. Disconnection deactivates mappings.';

CREATE INDEX business_square_locations_business_active_idx
ON public.business_square_locations
    (business_id, connection_id)
WHERE is_active = true;

ALTER TABLE public.business_square_locations
ENABLE ROW LEVEL SECURITY;

-- Owners and admins may view their business location mappings.
CREATE POLICY "Business admins can view Square location mappings"
ON public.business_square_locations
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.business_members AS membership
        WHERE membership.business_id =
            business_square_locations.business_id
          AND membership.user_id = (SELECT auth.uid())
          AND membership.role IN ('owner', 'admin')
    )
);

-- No direct browser writes.
REVOKE ALL ON public.business_square_locations
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.business_square_locations
TO authenticated;

GRANT ALL ON public.business_square_locations
TO service_role;

-- Prevent activating a mapping unless its exact Square connection is connected.
CREATE OR REPLACE FUNCTION
public.validate_business_square_location_connection()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
    IF NEW.is_active THEN
        PERFORM 1
        FROM public.business_payment_connections AS connection
        WHERE connection.id = NEW.connection_id
          AND connection.business_id = NEW.business_id
          AND connection.provider = 'square'
          AND connection.status = 'connected'
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'An active Square location requires a connected business Square account'
                USING ERRCODE = '55000';
        END IF;

        NEW.deactivated_at := NULL;
    ELSE
        NEW.deactivated_at := COALESCE(NEW.deactivated_at, now());
    END IF;

    RETURN NEW;
END;
$function$;

ALTER FUNCTION
public.validate_business_square_location_connection()
OWNER TO postgres;

REVOKE ALL ON FUNCTION
public.validate_business_square_location_connection()
FROM PUBLIC, anon, authenticated;

CREATE TRIGGER validate_business_square_location_connection
BEFORE INSERT OR UPDATE OF
    business_id,
    connection_id,
    provider,
    is_active
ON public.business_square_locations
FOR EACH ROW
EXECUTE FUNCTION
public.validate_business_square_location_connection();

-- Deactivate every location mapping when its Square connection is no longer connected.
CREATE OR REPLACE FUNCTION
public.deactivate_disconnected_square_locations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
    IF NEW.provider = 'square'
       AND NEW.status <> 'connected'
       AND OLD.status IS DISTINCT FROM NEW.status THEN

        UPDATE public.business_square_locations
        SET is_active = false,
            deactivated_at = now(),
            updated_at = now()
        WHERE business_id = NEW.business_id
          AND connection_id = NEW.id
          AND provider = 'square'
          AND is_active = true;
    END IF;

    RETURN NEW;
END;
$function$;

ALTER FUNCTION
public.deactivate_disconnected_square_locations()
OWNER TO postgres;

REVOKE ALL ON FUNCTION
public.deactivate_disconnected_square_locations()
FROM PUBLIC, anon, authenticated;

CREATE TRIGGER deactivate_disconnected_square_locations
AFTER UPDATE OF status
ON public.business_payment_connections
FOR EACH ROW
EXECUTE FUNCTION
public.deactivate_disconnected_square_locations();

CREATE TRIGGER set_business_square_locations_updated_at
BEFORE UPDATE ON public.business_square_locations
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();

COMMIT;
