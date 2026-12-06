import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleWithCal,sharedAvailability} from '../backend/cal.mjs';

const job={name:'Test',email:'test@example.test',date:'2026-12-09',time:'14:00',reference:'SAP-TEST',version:2,operation:'creating',uid:null};
function fixture(changes={}){
  const calls=[];
  const db=async (_sql,params)=>{
    const [, , version, action, detail]=params;
    calls.push({action,version,detail});
    if(['create_cal','retry_sync','begin_cancel'].includes(action))return {...job,...changes};
    return {ok:true};
  };
  return {db,calls};
}
test('confirmed Meet link uses the Manila slot and saves the provider booking first',async()=>{
  const {db,calls}=fixture();
  const result=await scheduleWithCal(db,'founder',{id:'request',version:1,action:'schedule'},async(path,body)=>{
    assert.equal(path,'');assert.equal(body.start,'2026-12-09T06:00:00.000Z');
    assert.equal(body.attendee.email,job.email);
    return Response.json({data:{uid:'exampleUid',meetingUrl:'https://meet.google.com/abc-defg-hij',status:'accepted'}});
  });
  assert.ok(result.ok);assert.deepEqual(calls.map(x=>x.action),['create_cal','store_uid','finish_create']);
});
test('a busy slot releases the claim but an ambiguous provider result does not duplicate the invitation',async()=>{
  for(const [code,actions] of [[409,['create_cal','release_create']],[502,['create_cal']]]){
    const {db,calls}=fixture();const res=await scheduleWithCal(db,'founder',{id:'request',version:1,action:'schedule'},async()=>new Response('',{status:code}));
    assert.ok(res.error);assert.deepEqual(calls.map(x=>x.action),actions);
  }
});
test('recovering an unrelated booking cannot attach someone else’s link',async()=>{
  const {db,calls}=fixture();
  const result=await scheduleWithCal(db,'founder',{id:'request',version:2,action:'sync',recoveryUid:'exampleUid'},
    async()=>Response.json({data:{uid:'exampleUid',metadata:{starappleReference:'different'}}}));
  assert.equal(result.error,'cal_recovery');assert.equal(calls.length,1);
});
test('cancellation retries complete locally when Cal already cancelled the invitation',async()=>{
  const {db,calls}=fixture({uid:'exampleUid',operation:'cancelling'});
  const result=await scheduleWithCal(db,'founder',{id:'request',version:2,action:'sync'},async (url,body)=>{
    assert.equal(url,'/exampleUid');assert.equal(body,undefined);return Response.json({data:{uid:'exampleUid',status:'cancelled'}});
  });
  assert.ok(result.ok);assert.equal(calls.at(-1).action,'finish_cancel');
});
test('public options require both Cal availability and a free StarApple slot',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({status:'success',data:{'2026-12-09':[{start:'2026-12-09T14:00:00+08:00'},{start:'2026-12-09T16:00:00+08:00'}]}}));
  const blocked=await sharedAvailability({'2026-12-09':['16:00']},Date.parse('2026-12-06T20:00:00Z'));
  assert.deepEqual(blocked['2026-12-09'],['09:00','11:00','16:00']);
});
