import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_FIELDS, newRecordDefaults } from '../backend/system-schema.mjs';
import { makeHandler } from '../backend/index.mjs';

const founder = '60000000-0000-4000-8000-000000000001';
const target = '60000000-0000-4000-8000-000000000002';
const origin = 'https://starappleapps.com';
const record = { ...Object.fromEntries(ALL_FIELDS.map(([k]) => [k,''])), ...newRecordDefaults('2026-12-07'), name:'Example system', features:[], updates:[] };
const write = (record, originHeader=origin) => new Request('https://api.example.test/admin/systems', {
  method:'POST', headers:{origin:originHeader}, body:JSON.stringify({action:'save',id:target,revision:0,record})
});

test('founder systems admit name-only entries with defaults and retain the revision contract', async () => {
  const calls = [];
  const app = makeHandler({getActor:async()=>founder,db:async(sql,args)=>{calls.push(args);return {item:{...record,revision:1}};}});
  assert.equal((await app.fetch(write(record))).status,200);
  assert.deepEqual(calls[0],[founder,'save',target,0,JSON.stringify(record)]);
  for(const invalid of [{...record,name:'  '},{...record,liveUrl:'file:///tmp/example'},{...record,updates:[{change:{}}]}]){
    assert.equal((await app.fetch(write(invalid))).status,400);
  }
  assert.equal((await app.fetch(write(record,'https://example.test'))).status,403);
  assert.equal(calls.length,1);
});

test('systems use founder authentication and report stale edits',async()=>{
  let queried=false;
  const get=new Request('https://api.example.test/admin/systems');
  assert.equal((await makeHandler({db:async()=>{queried=true;}}).fetch(get)).status,401);
  assert.equal(queried,false);
  const denied=makeHandler({getActor:async()=>founder,db:async()=>({error:'forbidden'})});
  assert.equal((await denied.fetch(get)).status,403);
  const stale=makeHandler({getActor:async()=>founder,db:async()=>({error:'stale'})});
  assert.equal((await stale.fetch(write(record))).status,409);
});
