SET LOCAL lock_timeout = '5s';

SET LOCAL statement_timeout = '300s';

LOCK TABLE public.athlete_profiles, public.seasons, public.mesocycles, public.microcycles, public.planned_sessions, public.daily_checkins, public.completed_sessions, public.adaptation_decisions, public.training_plan_revisions, public.audit_log, public.specialist_artifacts, public.specialist_reasoning_runs, public.activities, public.activity_sources, public.activity_journal_entries, public.training_plan_imports, public.performance_test_protocols, public.performance_tests IN ACCESS EXCLUSIVE MODE;

UPDATE public.athlete_profiles SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END WHERE jsonb_typeof(payload_json)='string';

ALTER TABLE public.athlete_profiles ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

UPDATE public.seasons SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END WHERE jsonb_typeof(payload_json)='string';

ALTER TABLE public.seasons ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

UPDATE public.mesocycles SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END WHERE jsonb_typeof(payload_json)='string';

ALTER TABLE public.mesocycles ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

UPDATE public.microcycles SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END WHERE jsonb_typeof(payload_json)='string';

ALTER TABLE public.microcycles ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

UPDATE public.planned_sessions SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END WHERE jsonb_typeof(payload_json)='string';

ALTER TABLE public.planned_sessions ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

UPDATE public.daily_checkins SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END WHERE jsonb_typeof(payload_json)='string';

ALTER TABLE public.daily_checkins ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

UPDATE public.completed_sessions SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END WHERE jsonb_typeof(payload_json)='string';

ALTER TABLE public.completed_sessions ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

UPDATE public.adaptation_decisions SET input_snapshot_json = CASE WHEN jsonb_typeof(input_snapshot_json)='string' AND pg_input_is_valid(input_snapshot_json #>> '{}','jsonb') THEN (input_snapshot_json #>> '{}')::jsonb ELSE input_snapshot_json END, previous_plan_json = CASE WHEN jsonb_typeof(previous_plan_json)='string' AND pg_input_is_valid(previous_plan_json #>> '{}','jsonb') THEN (previous_plan_json #>> '{}')::jsonb ELSE previous_plan_json END, decision_json = CASE WHEN jsonb_typeof(decision_json)='string' AND pg_input_is_valid(decision_json #>> '{}','jsonb') THEN (decision_json #>> '{}')::jsonb ELSE decision_json END, revised_plan_json = CASE WHEN jsonb_typeof(revised_plan_json)='string' AND pg_input_is_valid(revised_plan_json #>> '{}','jsonb') THEN (revised_plan_json #>> '{}')::jsonb ELSE revised_plan_json END WHERE jsonb_typeof(input_snapshot_json)='string' OR jsonb_typeof(previous_plan_json)='string' OR jsonb_typeof(decision_json)='string' OR jsonb_typeof(revised_plan_json)='string';

ALTER TABLE public.adaptation_decisions ADD CONSTRAINT ck_jsonb_input_snapshot_json CHECK (jsonb_typeof(input_snapshot_json) IN ('object'));

ALTER TABLE public.adaptation_decisions ADD CONSTRAINT ck_jsonb_previous_plan_json CHECK (previous_plan_json IS NULL OR jsonb_typeof(previous_plan_json) IN ('object','null'));

ALTER TABLE public.adaptation_decisions ADD CONSTRAINT ck_jsonb_decision_json CHECK (jsonb_typeof(decision_json) IN ('object'));

ALTER TABLE public.adaptation_decisions ADD CONSTRAINT ck_jsonb_revised_plan_json CHECK (revised_plan_json IS NULL OR jsonb_typeof(revised_plan_json) IN ('object','null'));

UPDATE public.training_plan_revisions SET revision_json = CASE WHEN jsonb_typeof(revision_json)='string' AND pg_input_is_valid(revision_json #>> '{}','jsonb') THEN (revision_json #>> '{}')::jsonb ELSE revision_json END WHERE jsonb_typeof(revision_json)='string';

ALTER TABLE public.training_plan_revisions ADD CONSTRAINT ck_jsonb_revision_json CHECK (jsonb_typeof(revision_json) IN ('object'));

UPDATE public.audit_log SET details_json = CASE WHEN jsonb_typeof(details_json)='string' AND pg_input_is_valid(details_json #>> '{}','jsonb') THEN (details_json #>> '{}')::jsonb ELSE details_json END WHERE jsonb_typeof(details_json)='string';

ALTER TABLE public.audit_log ADD CONSTRAINT ck_jsonb_details_json CHECK (jsonb_typeof(details_json) IN ('object'));

UPDATE public.specialist_artifacts SET payload_json = CASE WHEN jsonb_typeof(payload_json)='string' AND pg_input_is_valid(payload_json #>> '{}','jsonb') THEN (payload_json #>> '{}')::jsonb ELSE payload_json END, provenance_json = CASE WHEN jsonb_typeof(provenance_json)='string' AND pg_input_is_valid(provenance_json #>> '{}','jsonb') THEN (provenance_json #>> '{}')::jsonb ELSE provenance_json END WHERE jsonb_typeof(payload_json)='string' OR jsonb_typeof(provenance_json)='string';

ALTER TABLE public.specialist_artifacts ADD CONSTRAINT ck_jsonb_payload_json CHECK (jsonb_typeof(payload_json) IN ('object'));

ALTER TABLE public.specialist_artifacts ADD CONSTRAINT ck_jsonb_provenance_json CHECK (provenance_json IS NULL OR jsonb_typeof(provenance_json) IN ('object','null'));

UPDATE public.specialist_reasoning_runs SET selected_types_json = CASE WHEN jsonb_typeof(selected_types_json)='string' AND pg_input_is_valid(selected_types_json #>> '{}','jsonb') THEN (selected_types_json #>> '{}')::jsonb ELSE selected_types_json END, result_json = CASE WHEN jsonb_typeof(result_json)='string' AND pg_input_is_valid(result_json #>> '{}','jsonb') THEN (result_json #>> '{}')::jsonb ELSE result_json END WHERE jsonb_typeof(selected_types_json)='string' OR jsonb_typeof(result_json)='string';

ALTER TABLE public.specialist_reasoning_runs ADD CONSTRAINT ck_jsonb_selected_types_json CHECK (jsonb_typeof(selected_types_json) IN ('array'));

ALTER TABLE public.specialist_reasoning_runs ADD CONSTRAINT ck_jsonb_result_json CHECK (result_json IS NULL OR jsonb_typeof(result_json) IN ('array','null'));

UPDATE public.activities SET canonical_summary_json = CASE WHEN jsonb_typeof(canonical_summary_json)='string' AND pg_input_is_valid(canonical_summary_json #>> '{}','jsonb') THEN (canonical_summary_json #>> '{}')::jsonb ELSE canonical_summary_json END WHERE jsonb_typeof(canonical_summary_json)='string';

ALTER TABLE public.activities ADD CONSTRAINT ck_jsonb_canonical_summary_json CHECK (jsonb_typeof(canonical_summary_json) IN ('object'));

UPDATE public.activity_sources SET summary_json = CASE WHEN jsonb_typeof(summary_json)='string' AND pg_input_is_valid(summary_json #>> '{}','jsonb') THEN (summary_json #>> '{}')::jsonb ELSE summary_json END, intervals_json = CASE WHEN jsonb_typeof(intervals_json)='string' AND pg_input_is_valid(intervals_json #>> '{}','jsonb') THEN (intervals_json #>> '{}')::jsonb ELSE intervals_json END, samples_json = CASE WHEN jsonb_typeof(samples_json)='string' AND pg_input_is_valid(samples_json #>> '{}','jsonb') THEN (samples_json #>> '{}')::jsonb ELSE samples_json END, raw_payload_json = CASE WHEN jsonb_typeof(raw_payload_json)='string' AND pg_input_is_valid(raw_payload_json #>> '{}','jsonb') THEN (raw_payload_json #>> '{}')::jsonb ELSE raw_payload_json END WHERE jsonb_typeof(summary_json)='string' OR jsonb_typeof(intervals_json)='string' OR jsonb_typeof(samples_json)='string' OR jsonb_typeof(raw_payload_json)='string';

ALTER TABLE public.activity_sources ADD CONSTRAINT ck_jsonb_summary_json CHECK (jsonb_typeof(summary_json) IN ('object'));

ALTER TABLE public.activity_sources ADD CONSTRAINT ck_jsonb_intervals_json CHECK (jsonb_typeof(intervals_json) IN ('array'));

ALTER TABLE public.activity_sources ADD CONSTRAINT ck_jsonb_samples_json CHECK (jsonb_typeof(samples_json) IN ('array'));

ALTER TABLE public.activity_sources ADD CONSTRAINT ck_jsonb_raw_payload_json CHECK (jsonb_typeof(raw_payload_json) IN ('object'));

UPDATE public.activity_journal_entries SET deviations_json = CASE WHEN jsonb_typeof(deviations_json)='string' AND pg_input_is_valid(deviations_json #>> '{}','jsonb') THEN (deviations_json #>> '{}')::jsonb ELSE deviations_json END WHERE jsonb_typeof(deviations_json)='string';

ALTER TABLE public.activity_journal_entries ADD CONSTRAINT ck_jsonb_deviations_json CHECK (jsonb_typeof(deviations_json) IN ('array'));

UPDATE public.training_plan_imports SET producer_json = CASE WHEN jsonb_typeof(producer_json)='string' AND pg_input_is_valid(producer_json #>> '{}','jsonb') THEN (producer_json #>> '{}')::jsonb ELSE producer_json END, source_refs_json = CASE WHEN jsonb_typeof(source_refs_json)='string' AND pg_input_is_valid(source_refs_json #>> '{}','jsonb') THEN (source_refs_json #>> '{}')::jsonb ELSE source_refs_json END, bundle_json = CASE WHEN jsonb_typeof(bundle_json)='string' AND pg_input_is_valid(bundle_json #>> '{}','jsonb') THEN (bundle_json #>> '{}')::jsonb ELSE bundle_json END WHERE jsonb_typeof(producer_json)='string' OR jsonb_typeof(source_refs_json)='string' OR jsonb_typeof(bundle_json)='string';

ALTER TABLE public.training_plan_imports ADD CONSTRAINT ck_jsonb_producer_json CHECK (jsonb_typeof(producer_json) IN ('object'));

ALTER TABLE public.training_plan_imports ADD CONSTRAINT ck_jsonb_source_refs_json CHECK (jsonb_typeof(source_refs_json) IN ('array'));

ALTER TABLE public.training_plan_imports ADD CONSTRAINT ck_jsonb_bundle_json CHECK (jsonb_typeof(bundle_json) IN ('object'));

UPDATE public.performance_test_protocols SET definition_json = CASE WHEN jsonb_typeof(definition_json)='string' AND pg_input_is_valid(definition_json #>> '{}','jsonb') THEN (definition_json #>> '{}')::jsonb ELSE definition_json END WHERE jsonb_typeof(definition_json)='string';

ALTER TABLE public.performance_test_protocols ADD CONSTRAINT ck_jsonb_definition_json CHECK (jsonb_typeof(definition_json) IN ('object'));

UPDATE public.performance_tests SET protocol_snapshot_json = CASE WHEN jsonb_typeof(protocol_snapshot_json)='string' AND pg_input_is_valid(protocol_snapshot_json #>> '{}','jsonb') THEN (protocol_snapshot_json #>> '{}')::jsonb ELSE protocol_snapshot_json END, warm_up_json = CASE WHEN jsonb_typeof(warm_up_json)='string' AND pg_input_is_valid(warm_up_json #>> '{}','jsonb') THEN (warm_up_json #>> '{}')::jsonb ELSE warm_up_json END, environment_json = CASE WHEN jsonb_typeof(environment_json)='string' AND pg_input_is_valid(environment_json #>> '{}','jsonb') THEN (environment_json #>> '{}')::jsonb ELSE environment_json END, expected_targets_json = CASE WHEN jsonb_typeof(expected_targets_json)='string' AND pg_input_is_valid(expected_targets_json #>> '{}','jsonb') THEN (expected_targets_json #>> '{}')::jsonb ELSE expected_targets_json END, result_json = CASE WHEN jsonb_typeof(result_json)='string' AND pg_input_is_valid(result_json #>> '{}','jsonb') THEN (result_json #>> '{}')::jsonb ELSE result_json END, interpretation_refs_json = CASE WHEN jsonb_typeof(interpretation_refs_json)='string' AND pg_input_is_valid(interpretation_refs_json #>> '{}','jsonb') THEN (interpretation_refs_json #>> '{}')::jsonb ELSE interpretation_refs_json END WHERE jsonb_typeof(protocol_snapshot_json)='string' OR jsonb_typeof(warm_up_json)='string' OR jsonb_typeof(environment_json)='string' OR jsonb_typeof(expected_targets_json)='string' OR jsonb_typeof(result_json)='string' OR jsonb_typeof(interpretation_refs_json)='string';

ALTER TABLE public.performance_tests ADD CONSTRAINT ck_jsonb_protocol_snapshot_json CHECK (jsonb_typeof(protocol_snapshot_json) IN ('object'));

ALTER TABLE public.performance_tests ADD CONSTRAINT ck_jsonb_warm_up_json CHECK (jsonb_typeof(warm_up_json) IN ('object'));

ALTER TABLE public.performance_tests ADD CONSTRAINT ck_jsonb_environment_json CHECK (jsonb_typeof(environment_json) IN ('object'));

ALTER TABLE public.performance_tests ADD CONSTRAINT ck_jsonb_expected_targets_json CHECK (jsonb_typeof(expected_targets_json) IN ('object'));

ALTER TABLE public.performance_tests ADD CONSTRAINT ck_jsonb_result_json CHECK (result_json IS NULL OR jsonb_typeof(result_json) IN ('object','null'));

ALTER TABLE public.performance_tests ADD CONSTRAINT ck_jsonb_interpretation_refs_json CHECK (jsonb_typeof(interpretation_refs_json) IN ('array'));
