#!/usr/bin/env python3
"""A0.2d.2a transaction generator. No DB connection or execution capability.

Use only with reviewed, fresh, quiesced backup evidence and separate cutover
authorization. The host helper is imported only for its previously qualified
snapshot/ledger/normalization contracts, not its capture or restore CLI.
"""
import importlib.util
from pathlib import Path
import re

spec = importlib.util.spec_from_file_location(
    "a02d1_contract", Path(__file__).with_name("jsonb-a02d1-host-rehearsal.py"))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)

def guard(condition, code):
    if not re.fullmatch(r"[A-Z0-9_]+", code):
        raise ValueError("invalid guard identifier")
    return "DO $cut$ BEGIN IF ("+condition+") IS DISTINCT FROM TRUE THEN RAISE EXCEPTION '"+code+"'; END IF; END $cut$;"

def literal(value):
    # Arbitrary private evidence is encoded as UTF-8 hex; never interpolate SQL.
    return "convert_from(decode('"+value.encode("utf-8").hex()+"','hex'),'UTF8')"

def snapshot_into(table, normalized=False, shapes=False):
    if table not in ("raw_before","semantic_before","semantic_after"):
        raise ValueError("unknown snapshot table")
    statements = r.snapshot_sql(normalized,shapes).strip().rstrip(";").split(";\n")
    if not all(s.startswith("SELECT ") for s in statements):
        raise ValueError("unexpected snapshot statement")
    return ["INSERT INTO pg_temp."+table+"(line) "+s+";" for s in statements]

def equal(a,b,exclude=False):
    condition = " WHERE line NOT LIKE 'ledger|%' AND line NOT LIKE 'constraint|%' AND line NOT LIKE 'shape|%'" if exclude else ""
    left="SELECT line FROM pg_temp."+a+condition
    right="SELECT line FROM pg_temp."+b+condition
    return "NOT EXISTS(("+left+") EXCEPT ALL ("+right+")) AND NOT EXISTS(("+right+") EXCEPT ALL ("+left+"))"

def exact_subset(table,prefix,lines):
    actual="SELECT line FROM pg_temp."+table+" WHERE left(line,"+str(len(prefix))+")="+literal(prefix)
    expected="SELECT line FROM (VALUES "+",".join("("+literal(x)+")" for x in lines)+") v(line)"
    return "NOT EXISTS(("+actual+") EXCEPT ALL ("+expected+")) AND NOT EXISTS(("+expected+") EXCEPT ALL ("+actual+"))"

def shapes_guard(table, native=False):
    suffix=" AND split_part(line,'|',4)='0'" if native else ""
    return (
        "(SELECT count(*) FROM pg_temp."+table+" WHERE line LIKE 'shape|%')=33 AND "
        "NOT EXISTS(SELECT 1 FROM pg_temp."+table+" WHERE line LIKE 'shape|%' AND "
        "NOT (split_part(line,'|',5)='0'"+suffix+")) AND "
        "NOT EXISTS(SELECT 1 FROM pg_temp."+table+" WHERE line LIKE 'binding|%' AND "
        "(split_part(line,'|',2)='running' OR split_part(line,'|',4)<>'0'))"
    )

def build_transaction(raw, manifest):
    # Input is source (not restored) raw snapshot. Restore deparser equivalence
    # is intentionally NOT applied to this comparison with the same live DB.
    if manifest!=r.manifest():
        raise ValueError("unreviewed migration manifest")
    r.validate(raw,manifest[:-1])
    if len(raw)!=len(set(raw)):
        raise ValueError("duplicate expected snapshot line")
    migration = r.migration_sql()
    dba_guard = (
        "current_database()='sport_athlete' AND current_setting('server_version_num')::int BETWEEN 180000 AND 189999 "
        "AND NOT pg_is_in_recovery() AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) "
        "AND EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='sport_athlete_migrator') "
        "AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_athlete_app','sport_athlete_migrator') "
        "AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit))=2 "
        "AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles p ON p.oid=m.member OR p.oid=m.roleid WHERE p.rolname IN ('sport_athlete_app','sport_athlete_migrator')) "
        "AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()) "
        "AND NOT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database=current_database())"
    )
    out=[
        r"\set ON_ERROR_STOP on",
        "BEGIN ISOLATION LEVEL REPEATABLE READ;",
        "SET LOCAL timezone='UTC'; SET LOCAL datestyle='ISO,YMD'; SET LOCAL extra_float_digits=3;",
        "SET LOCAL search_path=public,pg_catalog;",
        "SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='600s';",
        "SELECT pg_stat_clear_snapshot();",
        guard(dba_guard,"CUTOVER_TARGET_OR_QUIESCENCE"),
        "SET LOCAL ROLE sport_athlete_migrator;",
        guard("current_user='sport_athlete_migrator'","CUTOVER_OWNER"),
        "SELECT pg_advisory_xact_lock(hashtext('sport-athlete-management-app:migrations'));",
        "LOCK TABLE "+", ".join("public."+t for t in r.TABLES+["schema_migrations"])+" IN ACCESS EXCLUSIVE MODE;",
        r.ledger_guard(manifest[:-1]),
    ]
    for table in ("expected_raw","raw_before","semantic_before","semantic_after"):
        out.append("CREATE TEMP TABLE "+table+"(line text NOT NULL) ON COMMIT DROP;")
    out.extend([
        "CREATE TEMP TABLE cutover_clock(t timestamptz NOT NULL) ON COMMIT DROP;",
        "CREATE TEMP TABLE cutover_sequence AS SELECT last_value,is_called FROM public.audit_log_id_seq;",
        "INSERT INTO pg_temp.expected_raw(line) VALUES "+",".join("("+literal(x)+")" for x in raw)+";",
    ])
    out+=snapshot_into("raw_before")
    out.append(guard(equal("raw_before","expected_raw"),"CUTOVER_FRESH_SNAPSHOT_MISMATCH"))
    out+=snapshot_into("semantic_before",True,True)
    out.extend([
        guard(shapes_guard("semantic_before"),"CUTOVER_BASELINE_SHAPES"),
        r"\echo A02D2_TX_BASELINE=PASS",
        "INSERT INTO pg_temp.cutover_clock VALUES(clock_timestamp());",
        migration,
        "INSERT INTO public.schema_migrations(migration_name,sha256) VALUES ("+
            literal(manifest[-1][0])+","+literal(manifest[-1][1])+");",
        r.ledger_guard(manifest),
        guard("(SELECT clock_timestamp()-t<=interval '300 seconds' FROM pg_temp.cutover_clock)","CUTOVER_MIGRATION_RUNTIME"),
        "SET LOCAL statement_timeout='600s';",
    ])
    out+=snapshot_into("semantic_after",False,True)
    out.extend([
        guard(shapes_guard("semantic_after",True),"CUTOVER_NATIVE_SHAPES"),
        guard(exact_subset("semantic_after","ledger|",r.ledger_lines(manifest)),"CUTOVER_LEDGER"),
        guard(exact_subset("semantic_after","constraint|",r.constraint_lines()),"CUTOVER_CONSTRAINTS"),
        guard(equal("semantic_before","semantic_after",True),"CUTOVER_SEMANTIC_MISMATCH"),
        guard("NOT EXISTS(SELECT 1 FROM pg_temp.cutover_sequence s CROSS JOIN public.audit_log_id_seq q WHERE s.last_value IS DISTINCT FROM q.last_value OR s.is_called IS DISTINCT FROM q.is_called)","CUTOVER_SEQUENCE_MUTATION"),
        "DROP TABLE pg_temp.cutover_sequence;",
        "RESET ROLE;",
        (r.ROOT/"deploy/postgres/03-verify-runtime.psql").read_text(),
        "SELECT pg_stat_clear_snapshot();",
        guard(dba_guard,"CUTOVER_FINAL_QUIESCENCE"),
        r"\echo A02D2_TX_PRECOMMIT=PASS",
        "COMMIT;",
        r"\echo A02D2_TX_COMMIT=PASS",
    ])
    return "\n".join(out)+"\n"
