import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeHandler } from '../backend/index.mjs';

const origin = 'https://starappleapps.com';
const founder = '00000000-0000-4000-8000-000000000001';
function post(path, data) {
  return new Request(origin + path, {
    method: 'POST', headers: {origin, 'Content-Type':'application/json'}, body: JSON.stringify(data)
  });
}
test('only an authorized enrollment returns a generated password, and SQL receives its digest', async () => {
  let accepted=false;
  let digest;
  const handler=makeHandler({getActor:async()=>founder,db:async(sql,[actor,email,proof])=>{
    assert.match(sql,/booking\.issue_initial_password/);
    assert.equal(actor,founder);
    assert.equal(email,'pending@example.test');
    digest=proof;
    return accepted ? {userId:founder} : {error:'forbidden'};
  }});
  const issue=()=>handler.fetch(post('/admin/initial-password',{email:'pending@example.test'}));
  const denied=await issue();
  assert.equal(denied.status,403);
  assert.equal((await denied.json()).temporaryPassword,undefined);
  accepted=true;
  const issued=await issue();
  assert.equal(issued.headers.get('cache-control'),'no-store');
  const {temporaryPassword}=await issued.json();
  assert.match(temporaryPassword,/^[A-Za-z0-9_-]{32}$/);
  assert.equal(createHash('sha256').update(temporaryPassword).digest('hex'),digest);
});
test('first-time activation requires the owner-issued password even after an email password reset',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    assert.ok(url.endsWith('/sign-in/email'));
    return Response.json({user:{id:founder,emailVerified:true}},{headers:{'set-cookie':'session=test-only; HttpOnly'}});
  });
  const handler=makeHandler({db:async sql=>{
    if(sql.includes('booking.founder_access'))return {state:'change_password'};
    assert.match(sql,/booking\.matches_initial_password/);
    return false;
  }});
  const before=process.env.NEON_AUTH_BASE_URL;
  process.env.NEON_AUTH_BASE_URL='https://auth.example.test';
  try{
    const res=await handler.fetch(post('/founder-password',{email:'pending@example.test',currentPassword:'reset-selected-password',newPassword:'different-password'}));
    assert.equal(res.status,403);
    assert.equal((await res.json()).code,'invalid_initial');
  }finally{
    if(before===undefined)delete process.env.NEON_AUTH_BASE_URL;
    else process.env.NEON_AUTH_BASE_URL=before;
  }
});
