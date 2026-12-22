#!/usr/bin/env python3
import fcntl, json, os, subprocess, time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

os.umask(0o077)
ROOT = Path(__file__).resolve().parent
STATE = ROOT / 'checkpoint.json'
REV = '637ca426c96ff45050ed51327f97de526d74d3ab'
START, END, PILOT_END = date(2021,5,27), date(2026,12,13), date(2026,12,20)
FAMILIES = 'daily_summary,stress,weight,sleep_summary,vo2max'
FIELDS = ('added_fields','preserved_fields','scalar_values','invalid_fields','undated_fields')
TOTAL = ((END - START).days + 7) // 7
RETRY = {'TOKEN_HTTP_504', 'WELLNESS_HTTP_504', 'WELLNESS_TRANSPORT'}

class Hold(Exception): pass

def out(*args):
    print(datetime.now(timezone.utc).isoformat(timespec='seconds'), *args, flush=True)

def command(*args):
    return subprocess.run(args, text=True, capture_output=True)

def require(ok, reason):
    if not ok: raise Hold(reason)

def sport():
    r = command('docker','ps','--filter','label=coolify.resourceName=sport-athlete-management-app','--format','{{.ID}}')
    ids = r.stdout.split()
    require(r.returncode == 0 and len(ids) == 1, 'CONTAINER_COUNT')
    r = command('docker','inspect','--format','{{.Config.Image}}|{{.State.Health.Status}}',ids[0])
    require(r.returncode == 0 and r.stdout.strip().endswith(':'+REV+'|healthy'), 'REVISION_OR_HEALTH')
    return ids[0]

PROBE = '''import postgres from "postgres";
import {createHash} from "node:crypto";
const sql=postgres(process.env.DATABASE_URL,{max:1,connection:{default_transaction_read_only:"on"}});
try{
 const owner=process.env.AUTH_OWNER_SUBJECT;
 const [r]=await sql`SELECT w.first_date::text AS first,w.through_date::text AS through,w.state,b.profile_fingerprint,b.sync_state FROM garmin_wellness_sync w JOIN garmin_personal_bindings b ON b.athlete_id=w.athlete_id JOIN athletes a ON a.id=w.athlete_id AND a.active=TRUE WHERE w.athlete_id=${owner}`;
 if(!r||!r.through||r.state!=="ready"||!["ready","disabled"].includes(r.sync_state)||!owner)throw Error("CHECKPOINT_HOLD");
 const fp=String(r.profile_fingerprint).trim();
 if(!/^[a-f0-9]{64}$/.test(fp))throw Error("BINDING_HOLD");
 const scope=createHash("sha256").update(owner+":"+fp).digest("hex");
 console.log(JSON.stringify({first:r.first,through:r.through,scope}));
}finally{await sql.end();}'''

def binding(container=None):
    r = command('docker','exec','-w','/app',container or sport(),'node','--input-type=module','-e',PROBE)
    require(r.returncode == 0, 'CHECKPOINT_PROBE')
    try: b = json.loads(r.stdout)
    except (ValueError,TypeError): raise Hold('CHECKPOINT_PROBE_JSON')
    require(b.get('first') == str(START) and b.get('through','') >= str(PILOT_END), 'HISTORY_SCOPE')
    require(isinstance(b.get('scope'),str) and len(b['scope']) == 64, 'BINDING_SCOPE')
    return b['scope']

def save(s):
    tmp = ROOT / 'checkpoint.tmp'
    with tmp.open('w') as f:
        json.dump(s,f,indent=2); f.write('\n'); f.flush(); os.fsync(f.fileno())
    os.replace(tmp, STATE)
    fd=os.open(ROOT,os.O_DIRECTORY)
    try: os.fsync(fd)
    finally: os.close(fd)

def load(scope):
    spec = {'revision':REV,'from':str(START),'through':str(END),'families':FAMILIES,'weight_grams_confirmed':False,'binding_scope':scope}
    s=json.loads(STATE.read_text()) if STATE.exists() else {'spec':spec,'windows':[]}
    require(s.get('spec') == spec and isinstance(s.get('windows'),list), 'CHECKPOINT_CONTRACT')
    d=START
    for w in s['windows']:
        t=min(d+timedelta(days=6),END)
        require(d<=END and w['from']==str(d) and w['through']==str(t) and all(type(w[k]) is int and w[k]>=0 for k in FIELDS), 'CHECKPOINT_SEQUENCE')
        d=t+timedelta(days=1)
    return s,d

def quiet_period():
    # Protect the existing 04:15 schedule, regardless of Berlin or UTC clock.
    announced=False
    while True:
        now=datetime.now(timezone.utc)
        clocks=(now,now.astimezone(ZoneInfo('Europe/Berlin')))
        if not any(235 <= x.hour*60+x.minute < 290 for x in clocks): return
        if not announced: out('SCHEDULER_QUIET_PERIOD'); announced=True
        time.sleep(60)

def enrich(a,b,scope):
    for attempt in range(4):
        quiet_period()
        container=sport()
        require(binding(container)==scope,'BINDING_CHANGED')
        r=command('docker','exec','-e','GARMIN_WELLNESS_ENRICHMENT_ENABLED=true','-e','GARMIN_WEIGHT_GRAMS_CONFIRMED=false',container,'node','scripts/garmin-wellness-enrichment.mjs','--from='+str(a),'--through='+str(b),'--families='+FAMILIES,'--confirm=ENRICH')
        lines=r.stdout.splitlines()
        try: result=next(json.loads(x) for x in reversed(lines) if x.startswith('{'))
        except (ValueError,StopIteration): raise Hold('NO_VALID_CLI_RESULT')
        status=result.get('status')
        if r.returncode==0 and status=='PASS' and 'GARMIN_WELLNESS_ENRICHMENT=PASS' in lines:
            require(result.get('mode')=='enrich' and result.get('from')==str(a) and result.get('through')==str(b), 'RESULT_SCOPE')
            require(all(type(result.get(k)) is int and result[k]>=0 for k in FIELDS),'RESULT_COUNTERS')
            require(result['scalar_values']>=result['added_fields']+result['preserved_fields'],'RESULT_COUNTERS')
            pending=result.get('pending_weight_fields')
            require(isinstance(pending,list) and all(x in ('weight','bodyFat','bodyWater','muscleMass','boneMass') for x in pending),'WEIGHT_PENDING_RESULT')
            return {'from':str(a),'through':str(b),**{k:result[k] for k in FIELDS},'pending_weight_fields':pending}
        reason=result.get('reason')
        if attempt<3 and ((r.returncode==1 and status=='HOLD' and reason in RETRY) or (r.returncode==2 and status=='BLOCKED' and reason=='WELLNESS_LOCK_BUSY')):
            delay=(30,60,120)[attempt] if reason=='WELLNESS_LOCK_BUSY' else (120,300,600)[attempt]
            out('RETRY',a,b,reason,delay); time.sleep(delay); continue
        safe=reason if isinstance(reason,str) and reason.isascii() and reason.replace('_','').isalnum() and len(reason)<=64 else 'CLI_UNEXPECTED'
        raise Hold(safe)
    raise Hold('RETRY_EXHAUSTED')

def main():
    with (ROOT/'runner.lock').open('a') as lock:
        try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError: raise Hold('RUNNER_ALREADY_ACTIVE')
        scope=binding()
        s,d=load(scope)
        save(s)
        out('G2B2H_START',f'{len(s["windows"])}/{TOTAL}', 'next='+str(d))
        while d<=END:
            b=min(d+timedelta(days=6),END)
            w=enrich(d,b,scope)
            s['windows'].append(w); save(s)
            out('WINDOW_PASS',f'{len(s["windows"])}/{TOTAL}',json.dumps(w,separators=(',',':')))
            d=b+timedelta(days=1)
            if d<=END: time.sleep(10)
        require(binding()==scope,'BINDING_CHANGED')
        require(len(s['windows'])==TOTAL,'WINDOW_COUNT')
        totals={k:sum(w[k] for w in s['windows']) for k in FIELDS}
        totals.update(windows=len(s['windows']),through=str(END),pilot_through=str(PILOT_END),pending_weight_fields=sorted({x for w in s['windows'] for x in w.get('pending_weight_fields',[])}))
        out('SUMMARY',json.dumps(totals,separators=(',',':')))
        print('SPORT_G2B2H=PASS',flush=True)

if __name__=='__main__':
    try: main()
    except Hold as e:
        out('HOLD',str(e)); print('SPORT_G2B2H=HOLD',flush=True); raise SystemExit(1)
    except KeyboardInterrupt:
        out('INTERRUPTED'); print('SPORT_G2B2H=HOLD',flush=True); raise SystemExit(130)
    except Exception:
        out('UNEXPECTED'); print('SPORT_G2B2H=HOLD',flush=True); raise SystemExit(1)
