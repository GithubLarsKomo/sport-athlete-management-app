CREATE TABLE public.journal_period_reviews (
  id UUID PRIMARY KEY,
  athlete_id VARCHAR(64) NOT NULL REFERENCES public.athletes(id) ON DELETE CASCADE,
  kind VARCHAR(8) NOT NULL CHECK (kind IN ('daily','weekly')),
  period_from DATE NOT NULL,
  period_through DATE NOT NULL,
  recommendation_from DATE NOT NULL,
  recommendation_through DATE NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 100001),
  analysis TEXT NOT NULL CHECK (char_length(analysis) BETWEEN 1 AND 2500),
  recommendation TEXT NOT NULL CHECK (char_length(recommendation) BETWEEN 1 AND 2500),
  evidence_summary TEXT NOT NULL CHECK (char_length(evidence_summary) BETWEEN 1 AND 1000),
  uncertainties TEXT NOT NULL CHECK (char_length(uncertainties)<=600),
  data_coverage VARCHAR(8) NOT NULL CHECK (data_coverage IN ('complete','partial','unknown')),
  source_as_of TIMESTAMPTZ,
  period_complete BOOLEAN NOT NULL,
  author_type VARCHAR(16) NOT NULL CHECK (author_type='ai_assisted'),
  authored_by_subject VARCHAR(191) NOT NULL,
  request_id UUID NOT NULL,
  content_hash CHAR(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (athlete_id,kind,period_from,revision),
  UNIQUE (athlete_id,request_id),
  CHECK ((kind='daily' AND period_through=period_from) OR (kind='weekly' AND EXTRACT(ISODOW FROM period_from)=1 AND period_through=period_from+6)),
  CHECK (recommendation_from>=period_from AND recommendation_through>=recommendation_from AND recommendation_through-recommendation_from<7 AND recommendation_through<=period_through+31)
);

CREATE INDEX journal_period_reviews_athlete_date ON public.journal_period_reviews (athlete_id,period_from DESC,kind,revision DESC);
