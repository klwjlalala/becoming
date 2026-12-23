import test from 'node:test';
import assert from 'node:assert/strict';
import {filterPastSnapshot,parsePastRange} from '../past.mjs';

test('past range is inclusive and retains goals with entries in the period',()=>{
  const snapshot={
    learning_records:[{id:'current',updated_at:'2026-12-20T08:00:00.000Z'},{id:'old',updated_at:'2026-12-01T08:00:00.000Z'}],
    practice_records:[{id:'practice',completed_at:'2026-12-19T08:00:00.000Z'}],
    fragments:[{id:'fragment',created_at:'2026-12-18T08:00:00.000Z'},{id:'local-midnight',created_at:'2026-12-19T16:30:00.000Z'}],
    meaning_explorations:[{id:'exploration',created_at:'2026-12-20T08:00:00.000Z'}],
    goals:[
      {id:'new',created_at:'2026-12-20T08:00:00.000Z',entries:[]},
      {id:'entry',created_at:'2026-11-01T08:00:00.000Z',entries:[{id:'in',created_at:'2026-12-19T08:00:00.000Z'},{id:'out',created_at:'2026-12-01T08:00:00.000Z'}]},
      {id:'old',created_at:'2026-11-01T08:00:00.000Z',entries:[{id:'old-entry',created_at:'2026-12-01T08:00:00.000Z'}]}
    ]
  };
  const result=filterPastSnapshot(snapshot,{from:'2026-12-18',to:'2026-12-20'});
  assert.deepEqual(result.learning_records.map(x=>x.id),['current']);
  assert.deepEqual(result.practice_records.map(x=>x.id),['practice']);
  assert.deepEqual(result.fragments.map(x=>x.id),['fragment','local-midnight']);
  assert.deepEqual(result.meaning_explorations.map(x=>x.id),['exploration']);
  assert.deepEqual(result.goals.map(x=>x.id),['new','entry']);
  assert.deepEqual(result.goals[1].entries.map(x=>x.id),['in']);
  assert.deepEqual(snapshot.goals[1].entries.map(x=>x.id),['in','out']);
  const localResult=filterPastSnapshot(snapshot,{from:'2026-12-20',to:'2026-12-20',timezoneOffsetMinutes:-480});
  assert.deepEqual(localResult.fragments.map(x=>x.id),['local-midnight']);
  const sqliteResult=filterPastSnapshot({goals:[{id:'sqlite-utc',created_at:'2026-12-21 03:30:00',entries:[]},{id:'sqlite-local-next',created_at:'2026-12-20 16:30:00',entries:[]}]},{from:'2026-12-21',to:'2026-12-21',timezoneOffsetMinutes:0});
  assert.deepEqual(sqliteResult.goals.map(x=>x.id),['sqlite-utc']);
  const sqliteLocalResult=filterPastSnapshot({goals:[{id:'sqlite-utc',created_at:'2026-12-21 03:30:00',entries:[]},{id:'sqlite-local-next',created_at:'2026-12-20 16:30:00',entries:[]}]},{from:'2026-12-21',to:'2026-12-21',timezoneOffsetMinutes:-480});
  assert.deepEqual(sqliteLocalResult.goals.map(x=>x.id),['sqlite-utc','sqlite-local-next']);
});

test('past range parser rejects malformed and reversed dates',()=>{
  assert.deepEqual(parsePastRange(new URLSearchParams('from=2026-12-01&to=2026-12-20&tz_offset=-480')),{from:'2026-12-01',to:'2026-12-20',timezoneOffsetMinutes:-480});
  assert.deepEqual(parsePastRange(new URLSearchParams()),{from:null,to:null,timezoneOffsetMinutes:0});
  assert.throws(()=>parsePastRange(new URLSearchParams('from=12-01-2026')),/Invalid history date range/);
  assert.throws(()=>parsePastRange(new URLSearchParams('from=2026-02-31')),/Invalid history date range/);
  assert.throws(()=>parsePastRange(new URLSearchParams('from=2026-12-20&to=2026-12-01')),/Invalid history date range/);
  assert.throws(()=>parsePastRange(new URLSearchParams('from=2026-12-01&tz_offset=9999')),/Invalid history date range/);
  assert.throws(()=>parsePastRange(new URLSearchParams('from=2026-12-01&tz_offset=-1.5')),/Invalid history date range/);
});
