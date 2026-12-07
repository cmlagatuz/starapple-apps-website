import { validSystem } from './systems.mjs';
import { scheduleWithCal, sharedAvailability } from './cal.mjs';
import { renderNotification } from './email.mjs';
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';

const ORIGINS = new Set([
  'https://starappleapps.com',
  'https://starappleapps.web.app',
  'https://starappleapps.firebaseapp.com',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLOTS = new Set(['09:00','11:00','14:00','16:00']);
const SERVICES = new Set(['Custom App Development','Web Platforms','IT Consulting','Cloud Infrastructure','AI & Business Automation','Mobile Applications','Something else / Not sure yet','Discovery consultation']);
const BUDGETS = new Set(['','Under $5,000','$5,000–$15,000','$15,000–$50,000','$50,000+',"Let's discuss"]);
const LIMIT = 6 * 1024 * 1024;
const ERRORS = {
  rate_limit:[429,'Too many requests. Please try again tomorrow.'],
  site_request_limit:[429,'The site has reached its daily request limit.'],
  meeting_request_limit:[429,'This email has reached the limit of three appointment requests in 24 hours. To change an existing booking, reply to its receipt.'],
  quote_request_limit:[429,'This email has reached the limit of three quotation requests in 24 hours.'],
  invalid_slot:[400,'Choose a future weekday and one of the listed times.'],
  slot_taken:[409,'This slot is no longer available. Please choose a different time.'],
  request_conflict:[409,'This reference is already in use. Please start a new request.'],
  attachment_capacity:[503,'Attachment storage is temporarily full. Please submit without the attachment.'],
  invalid_file:[400,'The attachment is not supported.'],
  ineligible_founder:[409,'Choose an existing Neon user who is awaiting first-time founder setup.'],
  recent_issue:[409,'A password was just issued. Wait one minute before issuing another.'],
  invalid_initial:[403,'Use the temporary password issued by the workspace owner, or ask for a new one.'],
  forbidden:[403,'You do not have administrative access.'],
  not_found:[404,'Record not found.'],
  stale:[409,'The record has changed. Refresh and try again.'],
  cal_rejected:[409,'Cal.com could not book this slot. Check the organizer’s availability or use a meeting link.'],
  cal_rate:[429,'Cal.com is busy. Please try again shortly.'],
  cal_pending:[409,'Cal.com has the booking. Select Sync booking when the Google Meet link is ready.'],
  cal_recovery:[409,'Check the organizer’s Cal.com bookings and enter the matching booking UID to sync.'],
  sync_required:[409,'Refresh the calendar and sync this booking before changing its status.'],
  invalid_transition:[409,'This status change is not permitted.']
};

class InputError extends Error { constructor(message,status=400){ super(message);this.status=status; } }
function cors(origin){return ORIGINS.has(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'authorization, content-type','Access-Control-Max-Age':'600','Vary':'Origin'}:{};}
function response(origin,data,status=200,extra={}){
  return Response.json(data,{status,headers:{...cors(origin),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',...extra}});
}
function output(origin,data,status=200){
  if(!data || typeof data!=='object')throw Error('Unexpected database response');
  if(data.error){
    const [code,message]=ERRORS[data.error]||[503,'The service is temporarily unavailable.'];
    if(code===429 && Number.isInteger(data.retryAfter) && data.retryAfter>0){
      const minutes=Math.ceil(data.retryAfter/60);
      const wait=minutes>=60 ? Math.ceil(minutes/60)+' hour'+(minutes>60?'s':'') : minutes+' minute'+(minutes===1?'':'s');
      return response(origin,{error:message+' Try again in about '+wait+'.',code:data.error},code,{'Retry-After':String(data.retryAfter)});
    }
    return response(origin,{error:message,code:data.error},code);
  }
  return response(origin,data,status);
}
async function boundedBody(request,limit){
  const size=Number(request.headers.get('content-length')||0);
  if(size>limit)throw new InputError('Request is too large.',413);
  if(!request.body)throw new InputError('Request body required.');
  const reader=request.body.getReader();const chunks=[];let total=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit){await reader.cancel();throw new InputError('Request is too large.',413);}chunks.push(value);}}
  finally{reader.releaseLock();}
  return Buffer.concat(chunks,total);
}
function field(form,key,max,min=0){
  const values=form.getAll(key);if(values.length>1)throw new InputError('Duplicate field.');
  const value=values[0]??'';if(typeof value!=='string')throw new InputError('Invalid field.');
  const v=value.trim();if(v.length<min||v.length>max||v.includes('\0'))throw new InputError('Invalid '+key+'.');return v;
}
function hash(value){return createHash('sha256').update(value).digest('hex');}
function secret(){const k=process.env.CHALLENGE_SECRET;if(!k||k.length<32)throw Error('Challenge secret missing');return k;}
function mac(s){return createHmac('sha256',secret()).update(s).digest('base64url');}
function challenge(){
  const body=Date.now().toString(36)+'.'+randomBytes(16).toString('hex');
  return {challenge:body+'.'+mac(body)};
}
function validateChallenge(value){
  if(!/^[a-z0-9]+\.[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/.test(value))throw new InputError('Reload the booking form and try again.');
  const [ts,nonce,sig]=value.split('.');
  const elapsed=Date.now()-parseInt(ts,36);
  if(!Number.isFinite(elapsed)||elapsed<1500||elapsed>3600000||!timingSafeEqual(Buffer.from(sig),Buffer.from(mac(ts+'.'+nonce))))throw new InputError('Your booking session expired or was submitted too quickly. Try again.');
}
export async function parseInquiry(request){
  const type=request.headers.get('content-type')||'';
  if(!type.toLowerCase().startsWith('multipart/form-data;'))throw new InputError('Unsupported submission format.',415);
  const bytes=await boundedBody(request,LIMIT);let form;
  try{form=await new Response(bytes,{headers:{'Content-Type':type}}).formData();}catch{throw new InputError('Invalid form.');}
  if(field(form,'website',200))throw new InputError('Invalid submission.');
  const requestId=field(form,'requestId',36,36);
  if(!UUID.test(requestId))throw new InputError('Invalid request reference.');
  validateChallenge(field(form,'challenge',150,10));
  if(!['on','true','yes'].includes(field(form,'consent',10)))throw new InputError('Please agree to the contact and privacy terms.');
  const kind=field(form,'kind',7,3);
  if(!['meeting','rfq'].includes(kind))throw new InputError('Invalid request type.');
  const name=field(form,'name',100,2),email=field(form,'email',254,3).toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new InputError('Enter a valid email address.');
  const scope=field(form,'scope',100,1),budget=field(form,'budget',80,kind==='rfq'?1:0);
  if(!SERVICES.has(scope)||!BUDGETS.has(budget))throw new InputError('Select a valid service and budget.');
  const payload={kind,name,email,company:field(form,'company',120),scope,budget,brief:field(form,'brief',kind==='rfq'?5000:2000,kind==='rfq'?20:0),timeline:field(form,'timeline',80)};
  let file=null;
  if(kind==='meeting'){
    const meetingDate=field(form,'meetingDate',10,10),meetingTime=field(form,'meetingTime',5,5),meetingMethod=field(form,'meetingMethod',10,1);
    if(!validDate(meetingDate)||!SLOTS.has(meetingTime)||!['video','phone','email'].includes(meetingMethod)||field(form,'timezone',30)!=='Asia/Manila')throw new InputError('Choose a valid Philippine-time consultation slot.');
    Object.assign(payload,{meetingDate,meetingTime,meetingMethod});
  }
  const attachments=form.getAll('attachment');
  if(attachments.length>1)throw new InputError('Only one attachment is supported.');
  const attachment=attachments[0];
  if(attachment&&typeof attachment==='string')throw new InputError('Invalid attachment.');
  if(attachment?.size){
    if(kind!=='rfq'||attachment.size>5*1024*1024)throw new InputError('Attachment must be 5 MB or less.');
    const filename=attachment.name.normalize('NFKC').replace(/[^a-zA-Z0-9._ -]/g,'_').slice(0,160);
    const buffer=Buffer.from(await attachment.arrayBuffer());
    const hex=buffer.subarray(0,12).toString('hex'),ext=filename.split('.').at(-1).toLowerCase();
    if(!filename||!((ext==='pdf'&&hex.startsWith('255044462d'))||(['jpg','jpeg'].includes(ext)&&hex.startsWith('ffd8ff'))||(ext==='png'&&hex.startsWith('89504e470d0a1a0a'))||(ext==='doc'&&hex.startsWith('d0cf11e0a1b11ae1'))||(ext==='docx'&&hex.startsWith('504b0304'))))throw new InputError('Unsupported file or file signature.');
    payload.filename=filename;file=buffer.toString('base64');
  }
  return {requestId,payload,file,payloadHash:hash(JSON.stringify(payload)+'\n'+(file?hash(file):''))};
}
function validDate(value){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00Z');return !isNaN(+d)&&d.toISOString().slice(0,10)===value;
}
// Restricted parameterized one-shot transport. Every SQL operation returns JSON
// or text. The connection URL is only present in the function environment.
export async function database(query,params=[]){
  const conn=process.env.BOOKING_DATABASE_URL;if(!conn)throw Error('Database configuration missing');
  const url=new URL(conn);
  if(!url.hostname.endsWith('.neon.tech'))throw Error('Unexpected database host');
  const api='https://api.'+url.hostname.split('.').slice(1).join('.')+'/sql';
  const result=await fetch(api,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json','Neon-Connection-String':conn,'Neon-Raw-Text-Output':'true','Neon-Array-Mode':'true'},body:JSON.stringify({query,params:params.map(v=>v===null?null:String(v))})});
  if(!result.ok)throw Error('Database query failed: '+result.status);
  const data=await result.json();
  const value=data.rows?.[0]?.[0];if(typeof value!=='string')throw Error('Unexpected query result');
  return JSON.parse(value);
}
let jwks={until:0,keys:[]};
async function actor(request){
  const authorization=request.headers.get('authorization')||'';
  if(!authorization.startsWith('Bearer ')||authorization.length>8192)throw new InputError('Sign in first.',401);
  const token=authorization.slice(7),parts=token.split('.');
  if(parts.length!==3||parts.some(p=>!/^[A-Za-z0-9_-]+$/.test(p)))throw new InputError('Invalid session.',401);
  try{
    const header=JSON.parse(Buffer.from(parts[0],'base64url')),claims=JSON.parse(Buffer.from(parts[1],'base64url'));
    const issuer=new URL(process.env.NEON_AUTH_BASE_URL).origin,now=Math.floor(Date.now()/1000);
    if(header.alg!=='EdDSA'||typeof header.kid!=='string'||claims.iss!==issuer||!(claims.aud===issuer||(Array.isArray(claims.aud)&&claims.aud.includes(issuer)))||!Number.isFinite(claims.exp)||claims.exp<=now||!Number.isFinite(claims.iat)||claims.iat>now+30||claims.exp-claims.iat>960||(claims.nbf!=null&&(!Number.isFinite(claims.nbf)||claims.nbf>now))||!UUID.test(claims.sub)||claims.emailVerified!==true||claims.banned===true)throw Error('Invalid claims');
    let key=jwks.keys.find(k=>k.kid===header.kid);
    if(Date.now()>jwks.until||!key){
      const r=await fetch(process.env.NEON_AUTH_JWKS_URL,{redirect:'error',signal:AbortSignal.timeout(8000)});
      if(!r.ok)throw Error('JWKS unavailable');
      const data=await r.json();jwks={until:Date.now()+300000,keys:data.keys||[]};key=jwks.keys.find(k=>k.kid===header.kid);
    }
    if(!key||key.kty!=='OKP'||key.crv!=='Ed25519'||!verify(null,Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key,format:'jwk'}),Buffer.from(parts[2],'base64url')))throw Error('Invalid signature');
    return claims.sub;
  }catch{throw new InputError('Invalid or expired session. Sign in again.',401);}
}
export function meetingLink(value){
  let url;
  try{url=new URL(value);}catch{throw new InputError('Enter a Zoom or Google Meet joining link.');}
  const meet=url.hostname==='meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname);
  const zoom=(url.hostname==='zoom.us'||url.hostname.endsWith('.zoom.us')) && /^\/(j\/\d+|my\/[a-z0-9._-]+)\/?$/i.test(url.pathname);
  if(url.protocol!=='https:'||url.username||url.password||url.port||(!meet&&!zoom)||url.href.length>2048)throw new InputError('Enter a Zoom or Google Meet joining link.');
  return url.href;
}
const contactMailbox = 'info@starappleapps.com';

export async function deliverMeetingMail(db,send=fetch,target=null){
  const from=process.env.BOOKING_MAIL_FROM,key=process.env.RESEND_API_KEY;
  if(!key||!/^no-?reply@[a-z0-9.-]+$/i.test(from||''))return {configured:false};
  for(let i=0;i<(target?2:10);i++){
    let job=await db('SELECT booking.claim_mail($1::text)::text',[target]);
    if(!job.id)job=await db('SELECT booking.claim_quotation_mail($1::text)::text',[target]);
    if(!job.id)break;
    const quotation = job.event === 'quotation';
    const message = {
      from: 'StarApple Apps LLC <'+from+'>',
      to: [quotation ? contactMailbox : job.recipient],
      reply_to: quotation ? job.recipient : contactMailbox,
      subject: job.reference,
      ...renderNotification(job)
    };
    const res=await send('https://api.resend.com/emails',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':'meeting/'+job.id+'/'+job.event},
      body:JSON.stringify(message)
    });
    if(!res.ok)throw Error('Email delivery pending');
    if (quotation) await db('SELECT booking.finish_quotation_mail($1::uuid)::text',[job.id]);
    else await db('SELECT booking.finish_mail($1::uuid,$2::text)::text',[job.id,job.event]);
  }
  return {configured:true};
}
async function tryMeetingMail(db,target){
  // The reservation is committed. A delivery failure stays queued for the schedule.
  try{await deliverMeetingMail(db,fetch,target);}catch{console.warn('Appointment email queued for retry.');}
}
export function makeHandler({db=database,getActor=actor}={}){
 return {async fetch(request){
  const origin=request.headers.get('origin')||'',path=new URL(request.url).pathname.replace(/\/+$/,'')||'/';
  if(origin&&!ORIGINS.has(origin))return response('',{error:'Origin not allowed.'},403);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors(origin)});
  try{
    if(request.method==='POST' && path==='/founder-enrollment'){
      return response(origin,{allowed:false,error_code:'CREATOR_ONLY',error_message:'Ask the creator to provision your account in Neon.'});
    }
    if(request.method==='POST' && path==='/founder-password'){
      if(!ORIGINS.has(origin)) throw new InputError('Origin required.',403);
      const body=await boundedBody(request,4096);
      let data;
      try { data=JSON.parse(body.toString()); } catch { throw new InputError('Invalid request.'); }
      const {email,currentPassword,newPassword}=data||{};
      if(typeof email!=='string'||typeof currentPassword!=='string'||typeof newPassword!=='string'||newPassword.length<8||newPassword.length>128) throw new InputError('Use 8 to 128 characters for the new password.');
      if(newPassword===currentPassword) throw new InputError('Choose a password different from your temporary password.');
      const auth=process.env.NEON_AUTH_BASE_URL.replace(/\/$/,'');
      const post=(path,payload,cookie)=>fetch(auth+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json',Origin:origin,...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(payload)});
      const login=await post('/sign-in/email',{email,password:currentPassword});
      if(!login.ok) throw new InputError('Verify your email and current password.',401);
      const user=(await login.json()).user;
      const cookie=login.headers.getSetCookie().map(line=>line.split(';')[0]).join('; ');
      if(!cookie||!user?.emailVerified||!UUID.test(user.id)) throw new InputError('Email verification required.',403);
      const access=await db('SELECT booking.founder_access($1::uuid)::text',[user.id]);
      if(access.state!=='change_password') throw new InputError('Founder onboarding is unavailable.',403);
      const proof=hash(currentPassword);
      if(!await db('SELECT booking.matches_initial_password($1::uuid,$2)::text',[user.id,proof])) return output(origin,{error:'invalid_initial'});
      const changed=await post('/change-password',{currentPassword,newPassword,revokeOtherSessions:true},cookie);
      if(!changed.ok) throw new InputError('Password change failed.');
      await post('/sign-out',{},cookie);
      return output(origin,await db('SELECT booking.complete_issued_password($1::uuid,$2)::text',[user.id,proof]));
    }
    if(request.method==='POST' && path==='/meeting-mail'){
      const invocation=request.headers.get('x-neon-trigger-invocation-id');
      if(!invocation)throw new InputError('Unauthorized.',401);
      const event=JSON.parse((await boundedBody(request,8192)).toString());
      if(event.invocation_id!==invocation||event.trigger?.type!=='schedule'||event.trigger?.name!=='meeting-mail')throw new InputError('Unauthorized.',401);
      return response(origin,await deliverMeetingMail(db));
    }
    if(request.method==='GET' && path==='/calendar')return output(origin,await sharedAvailability(await db('SELECT booking.calendar_slots()::text')));
    if(request.method==='GET'&&path==='/health'){
      const data=await db("SELECT json_build_object('ok',true,'schema',to_regnamespace('booking') IS NOT NULL)::text");
      return response(origin,data);
    }
    if(request.method==='GET'&&path==='/challenge')return response(origin,challenge());
    if(request.method==='GET'&&path==='/availability'){
      const d=new URL(request.url).searchParams.get('date')||'';
      if(!validDate(d))throw new InputError('Invalid date.');
      return output(origin,await db('SELECT booking.availability($1::date)::text',[d]));
    }
    if(request.method==='POST'&&path==='/inquiries'){
      if(!ORIGINS.has(origin))throw new InputError('Origin required.',403);
      const {requestId,payloadHash,payload,file}=await parseInquiry(request);
      const result=await db('SELECT booking.submit($1::uuid,$2::text,$3::jsonb,$4::text)::text',[requestId,payloadHash,JSON.stringify(payload),file]);
      if(result.reference)await tryMeetingMail(db,result.reference);
      return output(origin,result,201);
    }
    if(path.startsWith('/admin/')){
      const id=await getActor(request);
      if(path==='/admin/systems' && request.method==='GET'){
        return output(origin,await db("SELECT booking.founder_systems($1::uuid,'list')::text",[id]));
      }
      if(path==='/admin/systems' && request.method==='POST'){
        if(!ORIGINS.has(origin))throw new InputError('Origin required.',403);
        const bytes=await boundedBody(request,128*1024);
        let data;
        try{data=JSON.parse(bytes.toString());}catch{throw new InputError('Invalid system request.');}
        if(!data || !UUID.test(data.id) || !Number.isSafeInteger(data.revision) || data.revision<0 || data.revision>=2147483647)
          throw new InputError('Invalid system reference.');
        if(data.action==='save'){
          if(!validSystem(data.record))throw new InputError('Check the system name, fields, and website addresses.');
        }else if(data.action!=='delete' || data.revision===0)throw new InputError('Invalid system action.');
        return output(origin,await db('SELECT booking.founder_systems($1::uuid,$2,$3::uuid,$4::integer,$5::jsonb)::text',
          [id,data.action,data.id,data.revision,data.action==='save'?JSON.stringify(data.record):null]));
      }
      if(request.method==='GET' && path==='/admin/access'){
        return output(origin,await db("SELECT (booking.founder_access($1::uuid) || jsonb_build_object('canIssue',booking.can_issue_password($1::uuid)))::text",[id]));
      }
      if(request.method==='POST' && path==='/admin/initial-password'){
        if(!ORIGINS.has(origin)) throw new InputError('Origin required.',403);
        let data;
        try { data=JSON.parse((await boundedBody(request,2048)).toString()); } catch { throw new InputError('Invalid request.'); }
        const email=data?.email;
        if(typeof email!=='string'||email.length>254||!email.includes('@')) throw new InputError('Enter the email you registered in Neon.');
        const temporaryPassword=randomBytes(24).toString('base64url');
        const target=await db('SELECT booking.issue_initial_password($1::uuid,$2,$3)::text',[id,email,hash(temporaryPassword)]);
        if(!UUID.test(target?.userId||'')) return output(origin,target);
        return response(origin,{userId:target.userId,temporaryPassword});
      }
      if(path==='/admin/profile' && ['GET','POST'].includes(request.method)){
        let changes=null;
        if(request.method==='POST'){
          if(!ORIGINS.has(origin))throw new InputError('Origin required.',403);
          const data=JSON.parse((await boundedBody(request,95000)).toString());
          if(typeof data.codename!=='string'||data.codename.length>60||typeof data.position!=='string'||data.position.length>80)throw new InputError('Check the name and position lengths.');
          changes={codename:data.codename.trim(),position:data.position.trim()};
          if('image' in data){
            if(data.image!==null && (typeof data.image!=='string'||data.image.length>90000||!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(data.image)))throw new InputError('Use a smaller profile photo.');
            changes.image=data.image;
          }
        }
        return output(origin,await db('SELECT booking.founder_profile($1::uuid,$2::jsonb)::text',[id,changes?JSON.stringify(changes):null]));
      }
      if(request.method==='GET' && path==='/admin/calendar'){
        const month=new URL(request.url).searchParams.get('month');
        if(!validDate(month+'-01'))throw new InputError('Choose a calendar month.');
        return output(origin,await db('SELECT booking.founder_calendar($1::uuid,$2::date)::text',[id,month+'-01']));
      }
      if(request.method==='POST' && path==='/admin/appointment'){
        if(!ORIGINS.has(origin))throw new InputError('Origin required.',403);
        const data=JSON.parse((await boundedBody(request,1500)).toString());
        if(!UUID.test(data.id)||!Number.isSafeInteger(data.version)||data.version<1)throw new InputError('Invalid appointment.');
        if(data.action==='delete')return output(origin,await db("SELECT booking.calendar_action($1::uuid,$2::uuid,$3::integer,'delete')::text",[id,data.id,data.version]));
        const result=await scheduleWithCal(db,id,data);
        if(result.ok && result.status==='confirmed')await tryMeetingMail(db,data.id);
        return output(origin,result);
      }
      if(request.method==='GET' && path==='/admin/tracker'){
        const params=new URL(request.url).searchParams;
        const kind=params.get('kind'),offset=Number(params.get('offset')||0);
        if(!['meeting','rfq'].includes(kind)||!Number.isSafeInteger(offset)||offset<0||offset>2147483647)throw new InputError('Invalid list.');
        return output(origin,await db('SELECT booking.tracker_page($1::uuid,$2::text,$3::integer)::text',[id,kind,offset]));
      }
      if(request.method==='POST' && path==='/admin/quote-reply'){
        if(!ORIGINS.has(origin))throw new InputError('Origin required.',403);
        const ref=new URL(request.url).searchParams.get('id')||'';
        if(!UUID.test(ref))throw new InputError('Invalid quote.');
        return output(origin,await db('SELECT booking.log_quote_reply($1::uuid,$2::uuid)::text',[id,ref]));
      }
      if(request.method==='GET'&&path==='/admin/inquiries'){
        const offset=Number(new URL(request.url).searchParams.get('offset')||0);
        if(!Number.isInteger(offset)||offset<0||offset>10000)throw new InputError('Invalid page.');
        return output(origin,await db('SELECT booking.admin_page($1::uuid,$2::integer)::text',[id,offset]));
      }
      if(request.method==='POST'&&path==='/admin/status'){
        if(!ORIGINS.has(origin))throw new InputError('Origin required.',403);
        if(!(request.headers.get('content-type')||'').startsWith('application/json'))throw new InputError('Expected JSON.',415);
        let payload;try{payload=JSON.parse((await boundedBody(request,4096)).toString('utf8'));}catch(e){if(e instanceof InputError)throw e;throw new InputError('Invalid JSON.');}
        if(!payload||!UUID.test(payload.id)||!Number.isInteger(payload.version)||payload.version<1||!['confirmed','declined','completed','reviewing','proposal','accepted'].includes(payload.status))throw new InputError('Invalid status request.');
        if(payload.status==='confirmed'){
          const result=await db("SELECT booking.calendar_action($1::uuid,$2::uuid,$3::integer,'confirmed',$4::text)::text",[id,payload.id,payload.version,meetingLink(payload.meetingUrl)]);
          if(result.ok)await tryMeetingMail(db,payload.id);
          return output(origin,result);
        }
        return output(origin,await db('SELECT booking.calendar_action($1::uuid,$2::uuid,$3::integer,$4::text)::text',[id,payload.id,payload.version,payload.status]));
      }
      if(request.method==='GET'&&path==='/admin/attachment'){
        const ref=new URL(request.url).searchParams.get('id')||'';
        if(!UUID.test(ref))throw new InputError('Invalid record.');
        const data=await db('SELECT booking.admin_attachment($1::uuid,$2::uuid)::text',[id,ref]);
        if(data.error)return output(origin,data);
        return new Response(Buffer.from(data.content,'base64'),{headers:{...cors(origin),'Cache-Control':'no-store','Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+data.filename.replace(/[^a-zA-Z0-9._ -]/g,'_')+'"','Access-Control-Expose-Headers':'Content-Disposition','X-Content-Type-Options':'nosniff'}});
      }
    }
    return response(origin,{error:'Not found.'},404);
  }catch(e){if(e instanceof InputError)return response(origin,{error:e.message},e.status);return response(origin,{error:'The service is temporarily unavailable. Please try again.'},503);}
 }};
}
export default makeHandler();
