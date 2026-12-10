-- Personal single-account binding, never credentials. Athlete deletion cascades.
CREATE TABLE garmin_personal_bindings (
  athlete_id VARCHAR(64) PRIMARY KEY REFERENCES athletes(id) ON DELETE CASCADE,
  profile_fingerprint CHAR(64) NOT NULL UNIQUE CHECK (profile_fingerprint ~ '^[a-f0-9]{64}$'),
  bound_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
