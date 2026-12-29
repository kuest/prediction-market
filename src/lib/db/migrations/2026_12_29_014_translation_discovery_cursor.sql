CREATE INDEX IF NOT EXISTS idx_events_translation_discovery_created_id
    ON public.events (created_at, id)
    WHERE status <> 'resolved' AND resolved_at IS NULL;
