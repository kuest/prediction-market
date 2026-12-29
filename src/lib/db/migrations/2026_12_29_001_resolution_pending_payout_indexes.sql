CREATE INDEX IF NOT EXISTS idx_conditions_resolved_missing_price
    ON public.conditions (id) WHERE resolved IS TRUE AND resolution_price IS NULL;

CREATE INDEX IF NOT EXISTS idx_outcomes_missing_binary_payout
    ON public.outcomes (condition_id) WHERE payout_value IS NULL AND outcome_index IN (0, 1);
