CREATE TABLE public.garmin_wellness_observations (
  athlete_id VARCHAR(64) NOT NULL REFERENCES public.garmin_personal_bindings(athlete_id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  family VARCHAR(32) NOT NULL,
  variant VARCHAR(16) NOT NULL CHECK (variant IN ('default','generic','cycling')),
  source_field VARCHAR(64) NOT NULL,
  metric_code VARCHAR(64) NOT NULL,
  unit VARCHAR(16) NOT NULL,
  value DOUBLE PRECISION NOT NULL CHECK (value BETWEEN 0 AND 1000000000),
  imported_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (athlete_id,local_date,family,variant,source_field,value)
);

CREATE TABLE public.garmin_wellness_coverage (
  athlete_id VARCHAR(64) NOT NULL REFERENCES public.garmin_personal_bindings(athlete_id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  family VARCHAR(32) NOT NULL,
  status VARCHAR(24) NOT NULL CHECK (status IN ('DATA','NO_CONTENT','NOT_FOUND','NO_DATED_DATA')),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (athlete_id,local_date,family)
);

CREATE TABLE public.garmin_wellness_sync (
  athlete_id VARCHAR(64) PRIMARY KEY REFERENCES public.garmin_personal_bindings(athlete_id) ON DELETE CASCADE,
  first_date DATE NOT NULL,
  through_date DATE,
  state VARCHAR(8) NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','hold')),
  hold_reason VARCHAR(64),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (through_date IS NULL OR through_date>=first_date),
  CHECK ((state='hold' AND hold_reason IS NOT NULL) OR (state='ready' AND hold_reason IS NULL))
);
