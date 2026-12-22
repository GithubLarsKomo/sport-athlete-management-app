import {wellnessDateValid,shiftWellnessDate} from '../domain/garmin-wellness-history.mjs';
export function createWellnessRepository(db){
  return {
    async listWellnessAnalytics(athleteId,{days,through}={}){
      const size=days??'28';
      if(!['7','28','90','365'].includes(size))return null;
      const today=new Date().toISOString().slice(0,10);
      if(through!==null&&through!==undefined&&(!wellnessDateValid(through)||through>=today))return null;
      return db.transaction(async tx=>{
        await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        await tx.query("SET LOCAL statement_timeout='10s'");
        const [sync]=await tx.query('SELECT first_date::text,through_date::text,state,hold_reason FROM garmin_wellness_sync WHERE athlete_id=?',[athleteId]);
        const end=through??sync?.through_date??shiftWellnessDate(today,-1);
        if(!wellnessDateValid(end)||end>=today)return null;
        const from=shiftWellnessDate(end,1-Number(size));
        const context_from=shiftWellnessDate(from,-28);
        if(!wellnessDateValid(from)||!wellnessDateValid(context_from)||context_from<'0001-01-01')return null;
        // Exact source identities and distinct daily scalar counts. No inferred
        // representative value for days with several different readings.
        const rows=await tx.query('SELECT local_date::text,family,variant,source_field,metric_code,unit,count(*)::int AS n,min(value) AS lo,max(value) AS hi FROM garmin_wellness_observations WHERE athlete_id=? AND local_date BETWEEN ? AND ? GROUP BY local_date,family,variant,source_field,metric_code,unit ORDER BY metric_code,family,variant,source_field,unit,local_date LIMIT 40001',[athleteId,context_from,end]);
        if(rows.length>40000)throw Error('WELLNESS_ANALYTICS_LIMIT');
        const coverage=await tx.query('SELECT local_date::text,family,status FROM garmin_wellness_coverage WHERE athlete_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date,family',[athleteId,from,end]);
        return {from,through:end,context_from,sync:sync??null,rows,coverage};
      });
    },
    async listWellnessLongitudinal(athleteId,{years,through}={}){
      const size=years??'6';
      if(!['1','3','6'].includes(size))return null;
      const today=new Date().toISOString().slice(0,10);
      if(through!==null&&through!==undefined&&(!wellnessDateValid(through)||through>=today))return null;
      return db.transaction(async tx=>{
        await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        await tx.query("SET LOCAL statement_timeout='10s'");
        const [sync]=await tx.query('SELECT first_date::text,through_date::text,state FROM garmin_wellness_sync WHERE athlete_id=?',[athleteId]);
        const end=through??sync?.through_date??shiftWellnessDate(today,-1);
        if(!wellnessDateValid(end)||end>=today)return null;
        const year=Number(end.slice(0,4))-Number(size)+1;
        if(year<1)return null;
        const from=String(year).padStart(4,'0')+'-01-01';
        // Aggregate only exact-source unique daily scalars. Ambiguous days
        // are counted but do not enter any monthly statistic. One bounded
        // read-only snapshot, no provider call, no row-level export.
        const rows=await tx.query(`WITH daily AS (
          SELECT local_date,family,variant,source_field,metric_code,unit,
                 count(*)::int AS n,min(value)::double precision AS sample
          FROM garmin_wellness_observations
          WHERE athlete_id=? AND local_date BETWEEN ? AND ?
          GROUP BY local_date,family,variant,source_field,metric_code,unit
        )
        SELECT to_char(local_date,'YYYY-MM') AS month,family,variant,source_field,metric_code,unit,
               count(*) FILTER (WHERE n=1)::int AS valid_days,
               count(*) FILTER (WHERE n>1)::int AS ambiguous_days,
               avg(sample) FILTER (WHERE n=1) AS mean,
               stddev_pop(sample) FILTER (WHERE n=1) AS sd
        FROM daily
        GROUP BY to_char(local_date,'YYYY-MM'),family,variant,source_field,metric_code,unit
        ORDER BY metric_code,family,variant,source_field,unit,month
        LIMIT 20001`,[athleteId,from,end]);
        if(rows.length>20000)throw Error('WELLNESS_LONGITUDINAL_LIMIT');
        return {from,through:end,years:Number(size),sync:sync??null,rows};
      });
    },
    async listWellness(athleteId,{from,through}={}){
      const [state]=await db.query('SELECT first_date::text,through_date::text,state,hold_reason,updated_at FROM garmin_wellness_sync WHERE athlete_id=?',[athleteId]);
      const today=new Date().toISOString().slice(0,10);
      through=through??state?.through_date??shiftWellnessDate(today,-1);
      if(!wellnessDateValid(through)||through>=today)return null;
      from=from??shiftWellnessDate(through,-29);
      if(!wellnessDateValid(from)||!wellnessDateValid(through)||from>through||through>=today||Date.parse(through)-Date.parse(from)>30*86400000)return null;
      const observations=await db.query('SELECT local_date::text,family,variant,source_field,metric_code,unit,value,imported_at FROM garmin_wellness_observations WHERE athlete_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date DESC,family,variant,source_field,value',[athleteId,from,through]);
      const coverage=await db.query('SELECT local_date::text,family,status,checked_at FROM garmin_wellness_coverage WHERE athlete_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date DESC,family',[athleteId,from,through]);
      return {from,through,sync:state??null,observations,coverage};
    }
  };
}
