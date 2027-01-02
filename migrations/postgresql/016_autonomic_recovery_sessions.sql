CREATE TABLE public.autonomic_recovery_sessions (
  athlete_id VARCHAR(64) NOT NULL REFERENCES public.athletes(id) ON DELETE CASCADE,
  session_uuid UUID NOT NULL,
  schema_version SMALLINT NOT NULL CHECK (schema_version=1),
  started_at TIMESTAMPTZ NOT NULL,
  local_date DATE NOT NULL,
  timezone VARCHAR(64) NOT NULL,
  active_seconds INTEGER NOT NULL CHECK (active_seconds IN (180,300,600)),
  breaths_per_minute DOUBLE PRECISION NOT NULL CHECK (breaths_per_minute BETWEEN 4.5 AND 8),
  inhale_fraction DOUBLE PRECISION NOT NULL CHECK (inhale_fraction IN (0.4,0.5,0.6)),
  ritual VARCHAR(8) NOT NULL CHECK (ritual IN ('day','evening')),
  mode VARCHAR(12) NOT NULL CHECK (mode IN ('breathing','live')),
  content_hash CHAR(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (athlete_id,session_uuid)
);

CREATE INDEX autonomic_recovery_athlete_date ON public.autonomic_recovery_sessions (athlete_id,local_date DESC,started_at DESC);
