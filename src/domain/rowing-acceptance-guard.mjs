// Explicit isolation gate, shared by operator script and synthetic tests.
export function assertIsolatedRowingTarget(target,marker){
 if(target?.db!=='sport_athlete_rowing_acceptance'||target.role!=='sport_athlete_rowing_reader'||target.replica!==false||marker?.readonly!=='on'||marker.marker!=='ROWING_ISOLATED_OWNER_ACCEPTANCE_V1')throw Error('ROWING_ACCEPTANCE_GUARD');
}
