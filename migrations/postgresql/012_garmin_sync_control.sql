-- Disabled by default; no activation endpoint in G2a.1.
ALTER TABLE garmin_personal_bindings
  ADD COLUMN sync_state VARCHAR(12) NOT NULL DEFAULT 'disabled',
  ADD COLUMN sync_claim UUID,
  ADD COLUMN sync_hold_reason VARCHAR(64),
  ADD COLUMN sync_state_changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD CONSTRAINT garmin_sync_state_valid CHECK (sync_state IN ('disabled','ready','running','hold')),
  ADD CONSTRAINT garmin_sync_claim_valid CHECK ((sync_state='running') = (sync_claim IS NOT NULL)),
  ADD CONSTRAINT garmin_sync_hold_valid CHECK ((sync_state='hold') = (sync_hold_reason IS NOT NULL));
