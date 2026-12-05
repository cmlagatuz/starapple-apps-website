// This personal event has Google Meet as its only location. Its booking UID stays server-side.
export const eventTypeId = 8187369;
const api = 'https://api.cal.com/v2/bookings';
const uidPattern = /^[A-Za-z0-9_-]{6,100}$/;
const meetPattern = /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/;

async function provider(path, body) {
  return fetch(api + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(18000),
    headers: {'cal-api-version':'2026-02-25', 'Content-Type':'application/json',
      ...(process.env.CAL_API_KEY ? {Authorization:'Bearer '+process.env.CAL_API_KEY} : {})},
    body: body ? JSON.stringify(body) : undefined
  });
}

export async function scheduleWithCal(db,actor,payload,send=provider) {
  const run=(action,version,detail=null)=>db('SELECT booking.calendar_action($1::uuid,$2::uuid,$3::integer,$4,$5)::text',
    [actor,payload.id,version,action,detail]);
  const action={schedule:'create_cal',sync:'retry_sync',cancel:'begin_cancel'}[payload.action];
  if(!action)return {error:'invalid_transition'};
  const job=await run(action,payload.version);
  if(job.error)return job;
  const start=new Date(job.date+'T'+job.time+':00+08:00').toISOString();
  let uid=job.uid, booking;
  if(action==='create_cal'){
    const response=await send('',{start,eventTypeId,attendee:{name:job.name,email:job.email,timeZone:'Asia/Manila'},
      metadata:{starappleReference:job.reference}});
    if(!response.ok){
      if([400,401,403,404,409,422,429].includes(response.status)){
        await run('release_create',job.version);
        return {error:response.status===429?'cal_rate':'cal_rejected'};
      }
      return {error:'sync_required'};
    }
    booking=(await response.json()).data;
    uid=booking?.uid;
  }else{
    uid=uid || payload.recoveryUid;
    if(!uidPattern.test(uid || ''))return {error:'cal_recovery'};
    const prior=await send('/'+uid);
    if(!prior.ok)return {error:'cal_recovery'};
    booking=(await prior.json()).data;
  }
  if(!uidPattern.test(uid || '') || booking?.uid!==uid)return {error:'cal_recovery'};
  if(!job.uid && action!=='create_cal' && (booking.metadata?.starappleReference!==job.reference ||
      booking.eventTypeId!==eventTypeId || Date.parse(booking.start)!==Date.parse(start) ||
      !booking.attendees?.some(person=>person.email?.toLowerCase()===job.email)))return {error:'cal_recovery'};
  if(!job.uid){
    const saved=await run('store_uid',job.version,uid);
    if(saved.error)return saved;
  }
  if(job.operation==='cancelling'){
    if(booking.status!=='cancelled'){
      const cancelled=await send('/'+uid+'/cancel',{cancellationReason:'StarApple declined this appointment.'});
      if(!cancelled.ok)return {error:'sync_required'};
    }
    return run('finish_cancel',job.version);
  }
  const url=[booking.meetingUrl,booking.location].find(value=>typeof value==='string' && meetPattern.test(value));
  if(booking.status!=='accepted' || !url)return {error:'cal_pending'};
  return run('finish_create',job.version,url);
}

const studioSlots=['09:00','11:00','14:00','16:00'];
const isoDay=time=>new Date(time).toISOString().slice(0,10);
let cachedAvailability;
async function openSlots(today){
  const start=Date.parse(today+'T00:00:00Z'),day=86400000;
  const windows=await Promise.all([0,30,60].map(async offset=>{
    const query=new URLSearchParams({eventTypeId:String(eventTypeId),timeZone:'Asia/Manila',
      start:isoDay(start+(offset+1)*day),end:isoDay(start+(offset+30)*day)});
    const res=await fetch('https://api.cal.com/v2/slots?'+query,{headers:{'cal-api-version':'2024-09-04','User-Agent':'StarApple/1'},
      redirect:'error',signal:AbortSignal.timeout(9000)});
    if(!res.ok)throw Error('Calendar availability unavailable');
    const body=await res.json();
    if(body.status!=='success'||!body.data||Array.isArray(body.data))throw Error('Invalid calendar availability');
    return Object.values(body.data).flat().map(slot=>Date.parse(slot.start));
  }));
  return new Set(windows.flat());
}
export async function sharedAvailability(occupied,now=Date.now()){
  const day=86400000, midnight=isoDay(now+8*3600000);
  if(!cachedAvailability||cachedAvailability.day!==midnight||cachedAvailability.expires<=now){
    const promise=openSlots(midnight);
    cachedAvailability={day:midnight,expires:now+60000,promise};
    promise.catch(()=>{if(cachedAvailability?.promise===promise)cachedAvailability=null;});
  }
  const open=await cachedAvailability.promise,blocked={...occupied};
  for(let offset=1;offset<=90;offset++){
    const date=isoDay(Date.parse(midnight+'T00:00:00Z')+offset*day);
    if([0,6].includes(new Date(date+'T00:00:00Z').getUTCDay()))continue;
    const unavailable=studioSlots.filter(time=>occupied[date]?.includes(time)||!open.has(Date.parse(date+'T'+time+':00+08:00')));
    if(unavailable.length)blocked[date]=unavailable;
  }
  return blocked;
}
