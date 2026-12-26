
-- SupportIQ: persistent conversations, messages, private agent state,
-- and secure anonymous website-chat sessions.

-- 1. Conversations
CREATE TABLE public.conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
    created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    channel text NOT NULL DEFAULT 'website',
    status text NOT NULL DEFAULT 'open',
    source_url text,
    customer_name text,
    customer_email text,
    customer_phone text,
    assigned_to uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    last_message_at timestamptz,
    resolved_at timestamptz,
    closed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT conversations_channel_check
        CHECK (channel IN ('website', 'dashboard')),

    CONSTRAINT conversations_status_check
        CHECK (status IN (
            'open',
            'waiting_for_customer',
            'waiting_for_staff',
            'resolved',
            'closed'
        )),

    CONSTRAINT conversations_customer_email_check
        CHECK (customer_email IS NULL OR length(customer_email) <= 320),

    CONSTRAINT conversations_source_url_check
        CHECK (source_url IS NULL OR length(source_url) <= 2048),

    CONSTRAINT conversations_business_id_id_unique
        UNIQUE (business_id, id)
);

CREATE INDEX conversations_business_created_idx
    ON public.conversations (business_id, created_at DESC);

CREATE INDEX conversations_business_status_idx
    ON public.conversations (business_id, status, updated_at DESC);

CREATE INDEX conversations_assigned_to_idx
    ON public.conversations (assigned_to)
    WHERE assigned_to IS NOT NULL;

CREATE TRIGGER conversations_updated_at
    BEFORE UPDATE ON public.conversations
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();


-- 2. Conversation messages
CREATE TABLE public.conversation_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    sender_type text NOT NULL,
    visibility text NOT NULL DEFAULT 'public',
    content text NOT NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT conversation_messages_sender_check
        CHECK (sender_type IN ('customer', 'assistant', 'staff', 'system')),

    CONSTRAINT conversation_messages_visibility_check
        CHECK (visibility IN ('public', 'internal')),

    CONSTRAINT conversation_messages_content_check
        CHECK (length(trim(content)) BETWEEN 1 AND 20000),

    CONSTRAINT conversation_messages_metadata_check
        CHECK (jsonb_typeof(metadata) = 'object'),

    CONSTRAINT conversation_messages_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES public.conversations (business_id, id)
        ON DELETE CASCADE
);

CREATE INDEX conversation_messages_history_idx
    ON public.conversation_messages (business_id, conversation_id, created_at);

CREATE INDEX conversation_messages_created_idx
    ON public.conversation_messages (created_at DESC);


-- 3. Private agent state.
-- This table is accessible only to trusted server-side operations.
CREATE TABLE public.conversation_agent_state (
    conversation_id uuid PRIMARY KEY,
    business_id uuid NOT NULL,
    state jsonb NOT NULL DEFAULT '{}'::jsonb,
    version integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT conversation_agent_state_version_check
        CHECK (version > 0),

    CONSTRAINT conversation_agent_state_json_check
        CHECK (jsonb_typeof(state) = 'object'),

    CONSTRAINT conversation_agent_state_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES public.conversations (business_id, id)
        ON DELETE CASCADE
);


-- 4. Secure anonymous website-chat sessions.
-- Store only a SHA-256 token hash, never the raw session token.
CREATE TABLE public.conversation_public_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT conversation_public_sessions_hash_check
        CHECK (token_hash ~ '^[a-f0-9]{64}$'),

    CONSTRAINT conversation_public_sessions_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES public.conversations (business_id, id)
        ON DELETE CASCADE
);

CREATE INDEX conversation_public_sessions_conversation_idx
    ON public.conversation_public_sessions (business_id, conversation_id);

CREATE INDEX conversation_public_sessions_expiry_idx
    ON public.conversation_public_sessions (expires_at)
    WHERE revoked_at IS NULL;


-- 5. Enable row-level security on all four tables.
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_agent_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_public_sessions ENABLE ROW LEVEL SECURITY;


-- 6. Conversations: business members can read.
CREATE POLICY "Business members can read conversations"
    ON public.conversations
    FOR SELECT
    TO authenticated
    USING (public.is_business_member(business_id));


-- Owners, admins, and agents can update conversations.
CREATE POLICY "Business staff can update conversations"
    ON public.conversations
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
        AND (
            assigned_to IS NULL
            OR EXISTS (
                SELECT 1
                FROM public.business_members bm
                WHERE bm.business_id = conversations.business_id
                  AND bm.user_id = conversations.assigned_to
            )
        )
    );


-- 7. Messages: business members can read conversation history.
CREATE POLICY "Business members can read conversation messages"
    ON public.conversation_messages
    FOR SELECT
    TO authenticated
    USING (
        public.is_business_member(business_id)
    );


-- Authenticated staff can add staff messages and internal notes.
-- Customer, assistant, and system messages are created server-side.
CREATE POLICY "Business staff can add staff messages"
    ON public.conversation_messages
    FOR INSERT
    TO authenticated
    WITH CHECK (
        sender_type = 'staff'
        AND public.has_business_role(
            business_id,
            ARRAY['owner', 'admin', 'agent']::text[]
        )
    );


-- 8. Explicitly restrict database access.
REVOKE ALL ON public.conversations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.conversation_messages FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.conversation_agent_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.conversation_public_sessions FROM PUBLIC, anon, authenticated;

-- Dashboard users can read conversations and update only operational fields.
GRANT SELECT ON public.conversations TO authenticated;

GRANT UPDATE (
    status,
    assigned_to,
    customer_name,
    customer_email,
    customer_phone,
    resolved_at,
    closed_at
) ON public.conversations TO authenticated;

-- Dashboard users can read messages and add staff messages.
GRANT SELECT ON public.conversation_messages TO authenticated;

GRANT INSERT (
    business_id,
    conversation_id,
    sender_type,
    visibility,
    content,
    metadata
) ON public.conversation_messages TO authenticated;

-- Trusted backend operations use the service role.
GRANT ALL ON public.conversations TO service_role;
GRANT ALL ON public.conversation_messages TO service_role;
GRANT ALL ON public.conversation_agent_state TO service_role;
GRANT ALL ON public.conversation_public_sessions TO service_role;


-- 9. Restrict internal message visibility.

DROP POLICY IF EXISTS
    "Business members can read conversation messages"
    ON public.conversation_messages;

-- Owners, admins, and agents can read all messages.
CREATE POLICY "Staff can read all conversation messages"
    ON public.conversation_messages
    FOR SELECT
    TO authenticated
    USING (
        public.has_business_role(
            business_id,
            ARRAY['owner', 'admin', 'agent']::text[]
        )
    );

-- Viewers can read public messages only.
CREATE POLICY "Viewers can read public conversation messages"
    ON public.conversation_messages
    FOR SELECT
    TO authenticated
    USING (
        visibility = 'public'
        AND public.has_business_role(
            business_id,
            ARRAY['viewer']::text[]
        )
    );
