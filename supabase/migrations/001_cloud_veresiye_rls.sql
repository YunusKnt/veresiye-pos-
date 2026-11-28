-- ============================================================================
-- VeresiyePro — Cloud Backend Schema (Supabase / PostgreSQL + Strict RLS)
-- Multi-tenant isolation per shop_id + Append-Only Immutable Ledger
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.shops (
    id          UUID PRIMARY KEY,
    name        TEXT NOT NULL,
    phone       TEXT,
    address     TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.shop_members (
    user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    shop_id     UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('admin', 'kasiyer')),
    full_name   TEXT NOT NULL,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, shop_id)
);

CREATE TABLE IF NOT EXISTS public.customers (
    id                  UUID PRIMARY KEY,
    shop_id             UUID NOT NULL REFERENCES public.shops(id) ON DELETE RESTRICT,
    full_name           TEXT NOT NULL,
    nickname            TEXT NOT NULL DEFAULT '',
    phone               TEXT NOT NULL DEFAULT '',
    address             TEXT NOT NULL DEFAULT '',
    note                TEXT NOT NULL DEFAULT '',
    credit_limit_kurus  BIGINT NOT NULL DEFAULT 0 CHECK (credit_limit_kurus >= 0),
    due_days            INTEGER NOT NULL DEFAULT 30 CHECK (due_days >= 0),
    status              TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif', 'kara_liste', 'arsiv')),
    created_by          TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cloud_customers_shop_updated
    ON public.customers(shop_id, updated_at);

CREATE TABLE IF NOT EXISTS public.import_batches (
    id              UUID PRIMARY KEY,
    shop_id         UUID NOT NULL REFERENCES public.shops(id) ON DELETE RESTRICT,
    source_filename TEXT NOT NULL,
    row_count       INTEGER NOT NULL CHECK (row_count >= 0),
    rolled_back_at  TIMESTAMPTZ,
    created_by      TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.ledger_entries (
    id                  UUID PRIMARY KEY, -- UUIDv7 generated on client device
    shop_id             UUID NOT NULL REFERENCES public.shops(id) ON DELETE RESTRICT,
    customer_id         UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
    entry_type          TEXT NOT NULL CHECK (entry_type IN ('borc', 'tahsilat', 'devir', 'iptal', 'yuvarlama')),
    signed_amount_kurus BIGINT NOT NULL CHECK (signed_amount_kurus != 0),
    payment_method      TEXT CHECK (payment_method IS NULL OR payment_method IN ('nakit', 'kart', 'havale')),
    note                TEXT NOT NULL DEFAULT '',
    reverses_entry_id   UUID REFERENCES public.ledger_entries(id) ON DELETE RESTRICT,
    import_batch_id     UUID REFERENCES public.import_batches(id) ON DELETE RESTRICT,
    created_by          TEXT NOT NULL,
    device_id           TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cloud_ledger_shop_created
    ON public.ledger_entries(shop_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cloud_ledger_reverses_once
    ON public.ledger_entries(reverses_entry_id)
    WHERE reverses_entry_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.ledger_items (
    id                  UUID PRIMARY KEY,
    ledger_entry_id     UUID NOT NULL REFERENCES public.ledger_entries(id) ON DELETE RESTRICT,
    product_name        TEXT NOT NULL,
    barcode             TEXT NOT NULL DEFAULT '',
    quantity            DOUBLE PRECISION NOT NULL CHECK (quantity > 0),
    unit_price_kurus    BIGINT NOT NULL CHECK (unit_price_kurus >= 0),
    line_total_kurus    BIGINT NOT NULL CHECK (line_total_kurus > 0)
);

-- ============================================================================
-- Append-Only Immutability Enforcement on Cloud Ledger
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prevent_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'IMMUTABLE_LEDGER: cloud ledger_entries cannot be updated or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_cloud_ledger_immutable ON public.ledger_entries;
CREATE TRIGGER trg_cloud_ledger_immutable
BEFORE UPDATE OR DELETE ON public.ledger_entries
FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

-- ============================================================================
-- Row-Level Security (RLS) — Strict Per-Shop Tenant Isolation
-- ============================================================================
ALTER TABLE public.shops          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_members   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_items   ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_shop_member(target_shop_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.shop_members
        WHERE shop_id = target_shop_id
          AND user_id = auth.uid()
          AND is_active = TRUE
    );
$$;

CREATE OR REPLACE FUNCTION public.is_shop_admin(target_shop_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.shop_members
        WHERE shop_id = target_shop_id
          AND user_id = auth.uid()
          AND role = 'admin'
          AND is_active = TRUE
    );
$$;

CREATE POLICY shops_member_read ON public.shops
    FOR SELECT USING (public.is_shop_member(id));

CREATE POLICY shop_members_self_read ON public.shop_members
    FOR SELECT USING (public.is_shop_member(shop_id));

CREATE POLICY customers_tenant_all ON public.customers
    FOR ALL USING (public.is_shop_member(shop_id))
    WITH CHECK (public.is_shop_member(shop_id));

CREATE POLICY import_batches_tenant_all ON public.import_batches
    FOR ALL USING (public.is_shop_member(shop_id))
    WITH CHECK (public.is_shop_member(shop_id));

-- Ledger: members can SELECT and INSERT; only admins can INSERT 'iptal' reversals
CREATE POLICY ledger_tenant_select ON public.ledger_entries
    FOR SELECT USING (public.is_shop_member(shop_id));

CREATE POLICY ledger_tenant_insert ON public.ledger_entries
    FOR INSERT WITH CHECK (
        public.is_shop_member(shop_id)
        AND (entry_type <> 'iptal' OR public.is_shop_admin(shop_id))
    );

CREATE POLICY ledger_items_tenant_select ON public.ledger_items
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.ledger_entries le
            WHERE le.id = ledger_items.ledger_entry_id
              AND public.is_shop_member(le.shop_id)
        )
    );

CREATE POLICY ledger_items_tenant_insert ON public.ledger_items
    FOR INSERT WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.ledger_entries le
            WHERE le.id = ledger_items.ledger_entry_id
              AND public.is_shop_member(le.shop_id)
        )
    );
