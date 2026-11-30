// Read-only projections of existing memory/understanding, never a second profile.
export function aboutOverview(store,memory,understanding){
  const source=id=>{const t=store.turn(id);return t?{turn_id:t.id,conversation_id:t.conversation_id,recorded_at:t.created_at}:null;};
  return {
    memory_enabled:!!memory,understanding_enabled:!!understanding,
    memories:(memory?.list(false)||[]).map(({id,key,category,quote,active,source_turn_id,recorded_at})=>({id,key,category,quote,active:!!active,recorded_at,source:source(source_turn_id)})),
    claims:(understanding?.list()||[]).map(({id,version,content,dimension,basis,scope,temporal_scope,user_validation,status,updated_at})=>({id,version,content,dimension,basis,scope,temporal_scope,user_validation,status,updated_at})),
    explorations:store.meaningExplorations(),saved_results:store.savedMeaningResults(),jobs:store.jobCounts()
  };
}
export function claimHistory(store,understanding,id){
  if(!understanding||!understanding.current(id))return null;
  return understanding.history(id).map(v=>({
    version:v.version,content:v.content,dimension:v.dimension,basis:v.basis,scope:JSON.parse(v.scope_json),temporal_scope:v.temporal_scope,user_validation:v.user_validation,status:v.status,created_at:v.created_at,revision_reason:v.revision_reason,
    evidence:v.evidence.map(e=>{const t=store.turn(e.source_turn_id);return {quote:e.quote,relation:e.relation,recorded_at:e.recorded_at,event_time:e.event_time,source:t?{turn_id:t.id,conversation_id:t.conversation_id}:null};})
  }));
}
