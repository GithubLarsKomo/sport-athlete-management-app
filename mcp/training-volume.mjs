// G0: descriptive training-volume analytics; not a load or readiness model.
// Input must be the source-policy-approved raw activity projection used by the
// existing read port. Authorization, complete fetch and source coverage remain
// responsibilities of that port. This module never reads or mutates a store.
import { groupActivitySessionsDetailed } from './analytics.mjs';

const MAX_DAYS = 28;
const MAX_ROWS = 400;
const DAY_MS = 86400000;
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit'
});
const tag = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const dateMs = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value < '1900-01-01' || value > '2199-12-31') throw new RangeError('INVALID_DATE');
  const time = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new RangeError('INVALID_DATE');
  }
  return time;
};
const metric = value => value === null || (Number.isFinite(value) && value >= 0);
const sorted = values => [...values].sort();
function knownMetric(rows, key) {
  const values = rows.map(r => r[key]).filter(v => v !== null).sort((a,b) => a-b);
  const sum = values.length ? values.reduce((a,b) => a+b, 0) : null;
  if (sum !== null && !Number.isFinite(sum)) throw new RangeError('METRIC_OVERFLOW');
  return { known_rows: values.length, missing_rows: rows.length-values.length, sum_known: sum };
}
function bucket(rows, withDistance = false) {
  return {
    retained_rows: rows.length,
    duration_s: knownMetric(rows, 'duration_s'),
    ...(withDistance ? { distance_m: knownMetric(rows, 'distance_m') } : {})
  };
}

/**
 * Descriptive aggregates over bounded, approved, raw projected activities.
 * Empty days indicate no observed rows, not rest. Retained-row sums may include
 * unresolved overlaps; no claim of provider completeness or true training load.
 * Distance is never summed across different activity types.
 */
export function summarizeTrainingVolume(rows, { from, through }) {
  const start = dateMs(from), end = dateMs(through);
  const days = (end-start)/DAY_MS+1;
  if (days < 1 || days > MAX_DAYS) throw new RangeError('INVALID_RANGE');
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new RangeError('SOURCE_LIMIT');
  for (const r of rows) {
    if (!r || typeof r.started_at !== 'string' ||
        !/(?:Z|[+-]\d{2}:\d{2})$/.test(r.started_at) ||
        !Number.isFinite(Date.parse(r.started_at)) ||
        typeof r.activity_type !== 'string' || !tag.test(r.activity_type) ||
        typeof r.source !== 'string' || !tag.test(r.source) ||
        !metric(r.duration_s) || !metric(r.distance_m) ||
        Object.hasOwn(r, 'grouped_segments')) throw new TypeError('SOURCE_SCHEMA_INVALID');
    const day = dayFormat.format(Date.parse(r.started_at));
    if (day < from || day > through) throw new RangeError('SOURCE_OUT_OF_RANGE');
  }
  const { sessions, ambiguous } = groupActivitySessionsDetailed(rows);
  const byDay = new Map(), byType = new Map();
  for (const session of sessions) {
    const day = dayFormat.format(Date.parse(session.started_at));
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(session);
    if (!byType.has(session.activity_type)) byType.set(session.activity_type, []);
    byType.get(session.activity_type).push(session);
  }
  const daily = Array.from({ length: days }, (_,i) => {
    const date = new Date(start+i*DAY_MS).toISOString().slice(0,10);
    return { local_date: date, ...bucket(byDay.get(date) ?? []) };
  });
  const total = bucket(sessions);
  const limitations = ['observed_rows_only', 'source_completeness_unknown', 'analytic_grouping', 'no_training_load_or_readiness_inference'];
  if (ambiguous) limitations.push('unresolved_rowing_overlap');
  if (total.duration_s.missing_rows) limitations.push('missing_duration');
  return {
    from, through, calendar_days: days,
    input_rows: rows.length,
    grouped_away_rows: rows.length-sessions.length,
    observed_days: byDay.size,
    days_without_rows: days-byDay.size,
    ambiguity_detected: ambiguous,
    ...total,
    // Strictly an observed-row total, not a complete or unique training estimate.
    // Suppress it if known ambiguity or missing values make it misleading.
    observed_duration_s: !ambiguous && total.duration_s.missing_rows === 0
      ? total.duration_s.sum_known : null,
    daily,
    by_activity_type: sorted(byType.keys()).map(activity_type => ({
      activity_type, ...bucket(byType.get(activity_type), true)
    })),
    limitations
  };
}
