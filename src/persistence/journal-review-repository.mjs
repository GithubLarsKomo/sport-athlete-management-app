import {createHash,randomUUID} from 'node:crypto';
import {reviewPeriod,validReviewRange} from '../domain/journal-review-period.mjs';
const columns="id,kind,period_from::text,period_through::text,recommendation_from::text,recommendation_through::text,revision,analysis,recommendation,evidence_summary,uncertainties,data_coverage,source_as_of,period_complete,author_type,created_at";
const iso=x=>x==null?null:new Date(x).toISOString();
const project=r=>({...r,revision:Number(r.revision),source_as_of:iso(r.source_as_of),created_at:iso(r.created_at)});
export class ReviewError extends Error{constructor(code){super(code);this.code=code;}}
const fail=code=>{throw new ReviewError(code);};
export async function listPeriodReviews(conn,athleteId,args){
 if(!validReviewRange(args))fail('INVALID_ARGUMENTS');
 const where='athlete_id=? AND period_from BETWEEN ?::date AND ?::date'+(args.kind?' AND kind=?':'');
 const params=[athleteId,args.from,args.through,...(args.kind?[args.kind]:[])];
 const rows=await conn.query(args.include_history?
 'SELECT '+columns+' FROM journal_period_reviews WHERE '+where+' ORDER BY period_from DESC,kind,revision DESC LIMIT ?':
 'SELECT * FROM (SELECT DISTINCT ON (kind,journal_period_reviews.period_from) '+columns+' FROM journal_period_reviews WHERE '+where+' ORDER BY kind,journal_period_reviews.period_from,revision DESC) latest ORDER BY period_from DESC,kind,revision DESC LIMIT ?',
 [...params,args.limit+1]);
 return {rows:rows.slice(0,args.limit).map(project),truncated:rows.length>args.limit};
}
export function createJournalReviewRepository(db){return {listPeriodReviews:(athleteId,args)=>listPeriodReviews(db,athleteId,args)};}
// Caller owns an authenticated read-write transaction and has locked the active owner.
// All revisions are append-only in the application. An identical request_id returns
// its original receipt, including after a lost response. A changed retry conflicts.
export async function savePeriodReview(conn,{athleteId,ownerSubject,input,today,now,authorize}){
 const period=reviewPeriod(input,today);if(!period)fail('INVALID_ARGUMENTS');
 if(input.source_as_of!==null&&Date.parse(input.source_as_of)>now.getTime()+60000)fail('INVALID_ARGUMENTS');
 const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
 await conn.query("SELECT pg_advisory_xact_lock(hashtext('sport-journal:period-review'),hashtext(?))",[athleteId]);
 await authorize();
 const [prior]=await conn.query('SELECT id,kind,period_from::text,revision,created_at,content_hash FROM journal_period_reviews WHERE athlete_id=? AND request_id=?',[athleteId,input.request_id]);
 const receipt=(r,idempotent)=>({id:r.id,kind:r.kind,period_from:r.period_from,revision:Number(r.revision),created_at:iso(r.created_at),idempotent});
 if(prior){if(prior.content_hash!==hash)fail('IDEMPOTENCY_CONFLICT');await authorize();return receipt(prior,true);}
 const [last]=await conn.query('SELECT COALESCE(max(revision),0)::int AS revision FROM journal_period_reviews WHERE athlete_id=? AND kind=? AND period_from=?::date',[athleteId,input.kind,input.period_from]);
 if(Number(last.revision)!==input.expected_revision)fail('REVISION_CONFLICT');
 const id=randomUUID(),revision=input.expected_revision+1;
 const [row]=await conn.query(
 "INSERT INTO journal_period_reviews(id,athlete_id,kind,period_from,period_through,recommendation_from,recommendation_through,revision,analysis,recommendation,evidence_summary,uncertainties,data_coverage,source_as_of,period_complete,author_type,authored_by_subject,request_id,content_hash) VALUES (?,?,?,?::date,?::date,?::date,?::date,?,?,?,?,?,?,?::timestamptz,?,'ai_assisted',?,?,?) RETURNING id,kind,period_from::text,revision,created_at",
 [id,athleteId,input.kind,input.period_from,period.period_through,input.recommendation_from,input.recommendation_through,revision,input.analysis,input.recommendation,input.evidence_summary,input.uncertainties,input.data_coverage,input.source_as_of,period.period_complete,ownerSubject,input.request_id,hash]);
 await conn.query("INSERT INTO audit_log(athlete_id,actor_subject,event_type,entity_type,entity_id,details_json) VALUES (?,?,'journal.review_saved','journal_period_review',?,?::text::jsonb)",[athleteId,ownerSubject,id,JSON.stringify({kind:input.kind,period_from:input.period_from,revision,author_type:'ai_assisted'})]);
 await authorize();
 return receipt(row,false);
}
