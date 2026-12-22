# G2b.2 — Garmin wellness completeness
Status: implementation candidate, 2026-12-22. User accepted G2b.1 dashboard visually and functionally. No production evidence for new fields yet.

## Evidence and scope
Historical provider results showed zero recognized dates for daily_summary/stress/weight despite HTTP responses. The official Personal API endpoint list and Garmin's official Python client confirm the routes, not the live shapes or units:
- https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
- https://github.com/garmin/connect-personal-api-python/blob/main/src/garmin_personal_api/client.py
Independent implementation references (candidate mapping, not live proof):
- https://pkg.go.dev/github.com/josephferrero/garmin-personal-go#DailySummaryV2 : V2 movement.steps.value, HR, stress, battery, intensity; WeightEntry and range wrappers.
- https://pkg.go.dev/github.com/dianabarsan/garmin-training/garmin-connect@v0.1.0#DailyStress : V2 explicitly named millisecond stress durations and respiration.
- https://github.com/cyberjunky/python-garminconnect/blob/master/garminconnect/typed.py : legacy daily/sleep scalars and nested sleepScores.overall.value.
- https://pkg.go.dev/github.com/dianabarsan/garmin-training/garmin-connect@v0.1.0#StressValues : nested range stress score and seconds verified by client author against V2 milliseconds; calorie, hydration, pulseOx and movement fields in same client. These remain candidates pending our live comparison.
- https://github.com/altommy7/garmin-mcp : reports gram/kilogram documentation discrepancy. Do not guess from magnitude. The default weight alias remains disabled. No conversion of arbitrary timestamps into calendar dates.

G2b.2 reads only exact dotted paths of approved numeric fields, preserves variant/field identity, explicit calendar dates, null/invalid distinctions and existing ten families. Daily sync uses expanded rules without new endpoints. Numeric weight date is a measurement timestamp, not an explicit local date; require calendarDate/calendarDateLocal or valid string date, no inferred day. Neighbor and aggregate entries not traversed. New ambiguous raw weight and composition fields remain disabled until a private comparison confirms all applicable units; operator sets GARMIN_WEIGHT_GRAMS_CONFIRMED=true only after that comparison. Explicit weightInGrams stays supported. Pending field names (never actual values) reported by inspection. No time-series or raw provider payload retention. Calories, sleep/respiration and VO2 aliases are candidate mappings pending live verification, no clinical interpretation.

## Targeted historical supplement
Same existing Garmin exclusive advisory lock, account identity and row revalidation; 1–7 days inside completed wellness history; explicit subset of daily_summary, stress, weight, sleep_summary, sleep_detail, vo2max. No schema change, no activity/wellness cursor or HOLD changes, no coverage rewrite. Inspect returns aggregate exact field/day counts and would-add/existing counts only; no data mutation. Enrich inserts only previously absent field groups, never modifies existing group, deletes nothing. Idempotent replay. Normal future daily sync retains existing refresh semantics. Latest regular family coverage can differ from supplemented observations; the UI now separately counts days with stored values. Failure of supplement leaves normal sync untouched. No automatic retries. 429/auth/identity/shape stop; bounded retries only after operator review of transient transport failures. Avoid scheduler collision; do not run a second sync task.

```sh
docker exec -e GARMIN_WELLNESS_ENRICHMENT_ENABLED=true "$SPORT" node scripts/garmin-wellness-enrichment.mjs --from=YYYY-MM-DD --through=YYYY-MM-DD --families=daily_summary,stress,weight --confirm=INSPECT
# only after reviewing aggregate field counts, use same window with --confirm=ENRICH
# optional -- via docker exec env GARMIN_WEIGHT_GRAMS_CONFIRMED=true only after private unit check
```

Pilot recent week, inspect then enrich, repeat and expect added_fields=0. Verify owner dashboard and compare new metrics/units privately against Garmin. Do not paste raw payloads or personal values. Historical expansion can use same seven-day batches for chosen families (no replay of activity or other wellness sources). If useful run explicit bounded history supplement after pilot; record completed ranges outside primary cursor. No automatic global history run or new schedule until acceptance. G2b.1 technical runtime marker and actual scheduled daily run remain separately unconfirmed. Standard backup suffices.
