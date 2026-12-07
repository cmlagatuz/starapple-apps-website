import { renderTracker } from './tracker.js?v=calendar1';
import { manilaToday } from './calendar-view.js';
import { renderIdentity } from './profile.js';
import { createAuthClient } from '/assets/founder-auth.js';
const auth='https://ep-solitary-block-bhb0oebn.neonauth.c-10.eu-central-1.aws.neon.tech/starapple/auth';
const client=createAuthClient(auth);
const api=new URL('.',window.STARAPPLE_CONFIG.apiEndpoint).href;
const el=id=>document.getElementById(id);
const form=document.querySelector('form');
let mode, page=0, pendingLogin, verificationLogin;
async function call(url,body,headers={}) {
  if(url.startsWith(auth+'/')){
    const routes={
      '/get-session':()=>client.getSession(),
      '/sign-in/email':()=>client.signIn.email(body),
      '/sign-out':()=>client.signOut(),
      '/email-otp/send-verification-otp':()=>client.emailOtp.sendVerificationOtp(body),
      '/email-otp/reset-password':()=>client.emailOtp.resetPassword(body),
      '/email-otp/request-password-reset':()=>client.emailOtp.requestPasswordReset(body),
      '/email-otp/verify-email':()=>client.emailOtp.verifyEmail(body),
      '/sign-in/social':()=>client.signIn.social(body)
    };
    const result=await routes[url.slice(auth.length)]();
    if(result.error){
      const error=new Error(result.error.message || 'Sign-in could not be completed.');
      error.status=result.error.status;error.code=result.error.code;throw error;
    }
    return result.data;
  }
  const response=await fetch(url,{method:body?'POST':'GET',cache:'no-store',headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const result=await response.json();
  if(!response.ok){const error=new Error(result.error || 'The founder service is unavailable.');error.status=response.status;error.code=result.code;throw error;}
  return result;
}
function button(label,fn,parent=el('actions')){
  const b=document.createElement('button');b.type='button';b.textContent=label;
  b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){el('message').textContent=e.message;}finally{b.disabled=false;}};parent.append(b);
}
const titles={login:'Log in to StarApple Apps',change:'Change your temporary password',reset:'Reset your password',code:'Reset password',verify:'Verify your email',dashboard:'Request tracker'};
let trackerKind='meeting',listRevision=0,canIssuePassword=false;
let unmountSystems, workspace;
function show(next){
  unmountSystems?.();
  unmountSystems=undefined;
  el('workspace-nav').hidden=next!=='dashboard';
  const issuance=el('founder-issuance');
  issuance.open=false;
  issuance.hidden=next!=='dashboard'||!canIssuePassword;
  clearIssuedPassword();
  if(next!=='dashboard'){canIssuePassword=false;listRevision++;trackerKind='meeting';page=0;calendarState={};}
  document.getElementById('founder-profile')?.remove();
  if(next!=='change') pendingLogin=undefined;
  if(next!=='verify') verificationLogin=undefined;
  el('emailLabel').hidden=el('email').hidden=el('email').disabled=next==='change';
  el('email').readOnly=next==='verify';
  el('resend-code').hidden=next!=='verify';
  document.body.dataset.mode=next;
  el('social').hidden=next!=='login';el('forgot').hidden=next!=='login';
  for(const control of eyes) setVisible(control,false);
  mode=next;form.reset();form.hidden=next==='dashboard';el('title').textContent=titles[next];el('message').textContent='';el('items').replaceChildren();el('actions').replaceChildren();
  for(const [label,id,modes] of [['current','password',['login']],['confirmation','confirm',['change','code']],['new','next',['change','code']],['codeLabel','code',['code','verify']]]){
    el(label).hidden=!modes.includes(next);el(id).disabled=el(label).hidden;el(id).required=!el(label).hidden;
  }
  validateConfirmation();
  el('submit').textContent=next==='login'?'Log in':titles[next];
  if(next==='dashboard')button('Sign out',async()=>{await call(auth+'/sign-out',{});show('login');});
  else if(next!=='login') button('Back to sign-in',()=>show('login'));
}
async function admin(path,body){
  const session=await call(auth+'/get-session');
  const token=session?.session?.token;if(!token)throw new Error('Your sign-in session could not be restored. Please sign in again.');return call(api+'admin/'+path,body,{Authorization:'Bearer '+token});
}
let calendarState={};
async function dashboard(){
  const revision=++listRevision;
  if(!calendarState.month)calendarState.month=manilaToday().slice(0,7);
  const source=trackerKind==='meeting'?'calendar?month='+calendarState.month:'tracker?kind=rfq&offset='+page;
  const selected=location.hash==='#requests'?'requests':'systems';
  workspace=selected;
  const [result,session,profile]=await Promise.all([selected==='requests'?admin(source):null,call(auth+'/get-session'),admin('profile')]);
  if(revision!==listRevision)return;
  show('dashboard');
  el('title').textContent=selected==='systems'?'Systems tracker':'Request tracker';
  for(const link of el('workspace-nav').querySelectorAll('a')){
    if(link.hash==='#'+selected)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  if(session?.user)el('title').before(renderIdentity(session.user,profile,async data=>{await admin('profile',data);await dashboard();}));
  if(selected==='systems'){
    try{
      const {mountSystems}=await import('/assets/founder-systems.js');
      if(revision!==listRevision)return;
      const host=document.createElement('div');
      el('items').append(host);
      unmountSystems=mountSystems(host,admin);
    }catch{if(revision===listRevision)el('message').textContent='The systems tracker could not load. Refresh this page to retry.';}
    return;
  }
  renderTracker(el('items'),result,trackerKind,page,{
    navigate:async(kind,offset)=>{trackerKind=kind;page=offset;await dashboard();},
    month:async(month)=>{calendarState.month=month;await dashboard();},
    appointment:async(row,action,recoveryUid)=>{
      if(action==='delete' && !window.confirm('Delete '+row.reference+' from the shared calendar?'))return;
      if(action==='cancel' && !window.confirm('Cancel the Cal.com invitation and decline '+row.reference+'?'))return;
      try{await admin('appointment',{id:row.id,version:row.version,action,recoveryUid});}
      catch(error){await dashboard();throw error;}
      await dashboard();
    },
    transition:async(row,status,meetingUrl)=>{if(status==='declined' && !window.confirm('Decline '+row.reference+'?'))return;await admin('status',{id:row.id,version:row.version,status,meetingUrl});await dashboard();},
    logReply:async(row)=>{await admin('quote-reply?id='+encodeURIComponent(row.id),{});await dashboard();},
    error:message=>{el('message').textContent=message;}
  },calendarState);
}
window.addEventListener('hashchange',async()=>{
  const selected=location.hash==='#requests'?'requests':'systems';
  if(mode==='dashboard' && selected!==workspace){
    try{await dashboard();}catch(error){el('message').textContent=error.message;}
  }
});
function clearIssuedPassword(){
  el('issuance-secret').value='';
  el('issuance-result').hidden=true;
  el('issuance-message').textContent='';
}
el('founder-issuance').addEventListener('toggle',()=>{
  if(!el('founder-issuance').open) clearIssuedPassword();
});
el('issuance-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const email=el('issuance-email').value.trim();
  const submit=el('issue-password');
  if(submit.disabled || mode!=='dashboard' || !canIssuePassword)return;
  clearIssuedPassword();
  submit.disabled=true;
  const emailInput=el('issuance-email');
  emailInput.readOnly=true;
  try{
    const issued=await admin('initial-password',{email});
    const result=await client.admin.setUserPassword({userId:issued.userId,newPassword:issued.temporaryPassword});
    if(result.error || !result.data?.status)throw new Error('Neon could not set the temporary password. Check your admin session and retry in one minute.');
    if(mode==='dashboard' && canIssuePassword && el('founder-issuance').open){
      el('issuance-secret').value=issued.temporaryPassword;
      el('issuance-result').hidden=false;
      el('issuance-message').textContent='Temporary password issued for '+email+'. Share it privately within 24 hours.';
    }
  }catch(error){
    if(mode==='dashboard') el('issuance-message').textContent=error.message;
  }finally{submit.disabled=false;emailInput.readOnly=false;}
});
el('issuance-email').addEventListener('input',clearIssuedPassword);
el('issuance-copy').onclick=async()=>{
  const field=el('issuance-secret');
  try{await navigator.clipboard.writeText(field.value);el('issuance-message').textContent='Temporary password copied.';}
  catch{field.select();el('issuance-message').textContent='Press Copy to copy the selected temporary password.';}
};
for (const control of document.querySelectorAll('#providers [data-provider]')) {
  control.addEventListener('click', async () => {
    control.disabled = true;
    el('message').textContent = '';
    try {
      const callbackURL = new URL('/founders/?return=1', location.origin).href;
      await call(auth+'/sign-in/social', {
        provider: control.dataset.provider,
        callbackURL,
        errorCallbackURL: new URL('/founders/?return=error', location.origin).href
      });
    } catch (error) {
      el('message').textContent = error.message;
    } finally {
      control.disabled = false;
    }
  });
}
el('forgot').onclick=()=>show('reset');
const eyes=document.querySelectorAll('button.reveal');
function setVisible(button,visible){
  const field=el(button.getAttribute('aria-controls'));
  field.type=visible?'text':'password';
  button.setAttribute('aria-pressed',String(visible));
  button.setAttribute('aria-label',(visible?'Hide ':'Show ')+button.dataset.fieldLabel);
  button.querySelector('.pupil').removeAttribute('transform');
}
for(const button of eyes){
  button.dataset.fieldLabel=button.getAttribute('aria-label').slice(5);
  button.append(el('eye-icon').content.cloneNode(true));
  button.onclick=()=>setVisible(button,button.getAttribute('aria-pressed')!=='true');
}
document.addEventListener('pointermove',event=>{
  if(event.pointerType==='touch'||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  for(const button of eyes){
    if(button.getAttribute('aria-pressed')!=='true')continue;
    const bounds=button.getBoundingClientRect();
    const dx=event.clientX-bounds.left-bounds.width/2;
    const dy=event.clientY-bounds.top-bounds.height/2;
    const scale=Math.max(30,Math.hypot(dx,dy));
    button.querySelector('.pupil').setAttribute('transform',`translate(${3*dx/scale} ${2*dy/scale})`);
  }
});
function validateConfirmation(){
  const confirm=el('confirm');
  const mismatch=!confirm.disabled && confirm.value.length>0 && confirm.value!==el('next').value;
  const message=mismatch?'Passwords do not match. Retype the new password.':'';
  confirm.setCustomValidity(message);
  confirm.setAttribute('aria-invalid',String(mismatch));
  el('match-error').textContent=message;
}
for(const id of ['next','confirm'])el(id).addEventListener('input',validateConfirmation);
async function enterPortal(credentials){
  try {
    const access=await admin('access');
    canIssuePassword=access.canIssue===true;
    if(access.state==='ready'){page=0;await dashboard();return;}
    if(access.state==='change_password' && credentials){
      pendingLogin=credentials;show('change');el('next').focus();return;
    }
    await call(auth+'/sign-out',{});
    throw new Error(access.state==='change_password'?'Sign in with your temporary password to finish founder setup.':'Access is limited to approved founders.');
  } catch(error) {
    if(error.status===401 || error.status===403) await call(auth+'/sign-out',{}).catch(()=>{});
    throw error;
  }
}
async function sendVerificationCode(){
  const {email}=verificationLogin;
  el('message').textContent='Sending your verification code…';
  try{
    await call(auth+'/email-otp/send-verification-otp',{email,type:'email-verification'});
    el('message').textContent='Enter the code sent to '+email+' to continue.';
  }catch(error){
    el('message').textContent=error.status===429
      ? 'Please wait a minute before requesting another code.'
      : 'We could not send the verification code. Select Resend code to try again.';
  }
}
function lockForm(locked){
  form.inert=locked;
  el('actions').inert=locked;
  el('submit').disabled=locked;
}
el('resend-code').onclick=async()=>{
  if(mode!=='verify' || form.inert)return;
  lockForm(true);
  try{await sendVerificationCode();}finally{lockForm(false);el('code').focus();}
};
form.onsubmit=async event=>{
  event.preventDefault();
  if(form.inert)return;
  lockForm(true);
  const email=el('email').value.trim(),password=el('password').value,otp=el('code').value;
  try{
    if(mode==='login'){
      try { await call(auth+'/sign-in/email',{email,password}); }
      catch(error){
        if(!['email_not_confirmed','EMAIL_NOT_VERIFIED'].includes(error.code)) throw error;
        show('verify');
        verificationLogin={email,password};
        el('email').value=email;
        await sendVerificationCode();
        return;
      }
      await enterPortal({email,password});
    }
    else if(mode==='change'){if(el('next').value!==el('confirm').value) throw new Error('The passwords must match.');
      await call(api+'founder-password',{email:pendingLogin.email,currentPassword:pendingLogin.password,newPassword:el('next').value});
      await call(auth+'/sign-out',{}).catch(()=>{});show('login');el('message').textContent='Sign in with your new password.';}
    else if(mode==='reset'){await call(auth+'/email-otp/request-password-reset',{email});show('code');el('email').value=email;el('message').textContent='Check your inbox for a reset code.';}
    else if(mode==='code'){if(el('next').value!==el('confirm').value) throw new Error('The passwords must match.');await call(auth+'/email-otp/reset-password',{email,otp,password:el('next').value});show('login');el('email').value=email;el('message').textContent='Your password was saved. Sign in with it.';}
    else if(mode==='verify'){
      const credentials=verificationLogin;
      await call(auth+'/email-otp/verify-email',{email:credentials.email,otp:otp.trim()});
      show('login');
      el('email').value=credentials.email;
      await call(auth+'/sign-in/email',credentials);
      await enterPortal(credentials);
    }
  }catch(e){el('message').textContent=e.code==='invalid_initial'?e.message:e.status===403?'Access requires a verified founder account and a changed temporary password.':e.message;}
  finally{
    lockForm(false);
    if(mode==='verify')el('code').focus();
    if(mode==='change')el('next').focus();
  }
};
async function restorePortal(){
  const callback = new URLSearchParams(location.search).get('return');
  const panel = document.querySelector('.panel');
  panel.inert = true;
  form.hidden = true;
  el('social').hidden = true;
  el('title').textContent = 'Checking your session…';
  try {
    if(callback === 'error') throw new Error('Social sign-in was cancelled or could not be completed.');
    const session = await call(auth+'/get-session');
    if(session?.user && session?.session?.token){
      await enterPortal();
    } else {
      show('login');
      if(callback) el('message').textContent = 'Sign-in did not complete. Please try again.';
    }
  } catch(error){
    show('login');
    el('message').textContent = error.status===403 ? 'Access is limited to approved founders.' : error.message;
  } finally {
    panel.inert = false;
    if(callback) history.replaceState(history.state,'','/founders/');
  }
}
restorePortal();
