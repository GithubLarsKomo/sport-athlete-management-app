import {wellnessDateValid,shiftWellnessDate} from '../domain/garmin-wellness-history.mjs';
export function createWellnessRepository(db){
  return {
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
