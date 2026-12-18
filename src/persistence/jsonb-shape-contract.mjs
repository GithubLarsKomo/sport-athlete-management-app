// Reviewed top-level shape contract for migrations 001–013.
// SQL NULL and JSON null are distinct, both permitted only at nullable fields.
export const jsonbShapes = {
  athlete_profiles:{payload_json:'object'},
  seasons:{payload_json:'object'},mesocycles:{payload_json:'object'},microcycles:{payload_json:'object'},
  planned_sessions:{payload_json:'object'},daily_checkins:{payload_json:'object'},completed_sessions:{payload_json:'object'},
  adaptation_decisions:{input_snapshot_json:'object',previous_plan_json:'object|null',decision_json:'object',revised_plan_json:'object|null'},
  training_plan_revisions:{revision_json:'object'},audit_log:{details_json:'object'},
  specialist_artifacts:{payload_json:'object',provenance_json:'object|null'},
  specialist_reasoning_runs:{selected_types_json:'array',result_json:'array|null'},
  activities:{canonical_summary_json:'object'},
  activity_sources:{summary_json:'object',intervals_json:'array',samples_json:'array',raw_payload_json:'object'},
  activity_journal_entries:{deviations_json:'array'},
  training_plan_imports:{producer_json:'object',source_refs_json:'array',bundle_json:'object'},
  performance_test_protocols:{definition_json:'object'},
  performance_tests:{protocol_snapshot_json:'object',warm_up_json:'object',environment_json:'object',expected_targets_json:'object',result_json:'object|null',interpretation_refs_json:'array'}
};

export const jsonbNormalizationMigration='013_native_jsonb_shapes.sql';

export function decodeLegacySql(col) {
  return "CASE WHEN jsonb_typeof("+col+")='string' AND pg_input_is_valid("+col+" #>> '{}','jsonb') THEN ("+col+" #>> '{}')::jsonb ELSE "+col+" END";
}

// The fresh schema renderer accepts the exact reviewed statements only.
// Never modify the migration text or its historical ledger hash after deployment.
export function jsonbNormalizationStatements() {
  const result=[
    "SET LOCAL lock_timeout = '5s'",
    "SET LOCAL statement_timeout = '300s'",
    "LOCK TABLE "+Object.keys(jsonbShapes).map(t=>'public.'+t).join(', ')+" IN ACCESS EXCLUSIVE MODE"
  ];
  for(const [table,cols] of Object.entries(jsonbShapes)) {
    const names=Object.keys(cols);
    result.push("UPDATE public."+table+" SET "+names.map(c=>c+" = "+decodeLegacySql(c)).join(', ')+" WHERE "+names.map(c=>"jsonb_typeof("+c+")='string'").join(' OR '));
    for(const [col,kind] of Object.entries(cols)) {
      const allowed=kind.split('|').map(v=>"'"+v+"'").join(',');
      const check=(kind.includes('|null')?col+" IS NULL OR ":"")+ "jsonb_typeof("+col+") IN ("+allowed+")";
      result.push("ALTER TABLE public."+table+" ADD CONSTRAINT ck_jsonb_"+col+" CHECK ("+check+")");
    }
  }
  return result;
}
