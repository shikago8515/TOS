-- Upgrade environments that already applied migration 010 while partial runs
-- were configured for manual-only analysis.
UPDATE run_observer_runs
SET analysis_policy = 'automatic',
    analysis_reason = 'outcome_needs_review'
WHERE outcome_category = 'needs_review'
  AND status = 'partial'
  AND analysis_policy = 'manual';
