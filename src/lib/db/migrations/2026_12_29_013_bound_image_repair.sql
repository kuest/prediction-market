ALTER TABLE public.markets
    ADD COLUMN IF NOT EXISTS icon_repair_at timestamptz,
    ADD COLUMN IF NOT EXISTS icon_repair_attempts integer NOT NULL DEFAULT 0;

ALTER TABLE public.events
    ADD COLUMN IF NOT EXISTS icon_repair_at timestamptz,
    ADD COLUMN IF NOT EXISTS icon_repair_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS icon_repair_reference text;

UPDATE public.markets SET icon_repair_at = now()
WHERE (icon_url IS NULL OR icon_url = '') AND is_active AND NOT is_resolved;

UPDATE public.events SET icon_repair_at = now()
WHERE (icon_url IS NULL OR icon_url = '') AND status IN ('active', 'draft') AND creator IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_markets_missing_icon_repair
    ON public.markets (icon_repair_at, condition_id)
    WHERE is_active AND NOT is_resolved AND icon_repair_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_events_missing_icon_repair
    ON public.events (icon_repair_at, id)
    WHERE status IN ('active', 'draft')
        AND creator IS NOT NULL AND icon_repair_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_markets_event_icon_source
    ON public.markets (event_id, updated_at DESC, condition_id DESC)
    WHERE is_active AND NOT is_resolved;

CREATE OR REPLACE FUNCTION public.market_icon_reference(metadata_text text, event_icon boolean)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
DECLARE
    reference jsonb;
BEGIN
    IF event_icon THEN
        reference := metadata_text::jsonb #> '{event,icon}';
    ELSE
        reference := metadata_text::jsonb -> 'icon';
    END IF;
    IF jsonb_typeof(reference) = 'string' AND length(btrim(reference #>> '{}')) <= 2048 THEN
        RETURN NULLIF(btrim(reference #>> '{}'), '');
    END IF;
    RETURN NULL;
EXCEPTION WHEN data_exception THEN
    RETURN NULL;
END;
$$;
