import { createAuthClient } from '/assets/founder-auth.js';
const auth='https://ep-solitary-block-bhb0oebn.neonauth.c-10.eu-central-1.aws.neon.tech/starapple/auth';
const client=createAuthClient(auth);
const api=new URL('.',window.STARAPPLE_CONFIG.apiEndpoint).href;
const el=id=>document.getElementById(id);
const form=document.querySelector('form');
let mode, page=0, pendingLogin, selectedProvider;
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
      '/sign-in/email-otp':()=>client.signIn.emailOtp(body),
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
  if(!response.ok){const error=new Error(result.error || 'The founder service is unavailable.');error.status=response.status;throw error;}
  return result;
}
function button(label,fn,parent=el('actions')){
  const b=document.createElement('button');b.type='button';b.textContent=label;
  b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){el('message').textContent=e.message;}finally{b.disabled=false;}};parent.append(b);
}
const titles={login:'Log in to StarApple Apps',change:'Change your temporary password',reset:'Set or reset password',code:'Reset password',verify:'Verify your email',providerEmail:'Verify founder email',providerCode:'Enter your founder email code',dashboard:'Appointments and quotes'};
function show(next){
  document.getElementById('founder-profile')?.remove();
  if(next!=='change') pendingLogin=undefined;
  el('emailLabel').hidden=el('email').hidden=el('email').disabled=next==='change';
  document.body.dataset.mode=next;
  el('social').hidden=next!=='login';el('forgot').hidden=next!=='login';
  for(const control of eyes) setVisible(control,false);
  mode=next;form.reset();form.hidden=next==='dashboard';el('title').textContent=titles[next];el('message').textContent='';el('items').replaceChildren();el('actions').replaceChildren();
  for(const [label,id,modes] of [['current','password',['login']],['confirmation','confirm',['change','code']],['new','next',['change','code']],['codeLabel','code',['code','verify','providerCode']]]){
    el(label).hidden=!modes.includes(next);el(id).disabled=el(label).hidden;el(id).required=!el(label).hidden;
  }
  validateConfirmation();
  el('submit').textContent=next==='login'?'Log in':titles[next];
  if(next==='dashboard')button('Sign out',async()=>{try{await call(auth+'/sign-out',{});}finally{show('login');}});
  else if(next!=='login') button('Back to sign-in',()=>show('login'));
}
async function admin(path,body){
  const session=await call(auth+'/get-session');
  const token=session?.session?.token;if(!token)throw new Error('Your sign-in session could not be restored. Please sign in again.');return call(api+'admin/'+path,body,{Authorization:'Bearer '+token});
}
async function dashboard(){
  const result=await admin('inquiries?offset='+page);show('dashboard');
  const session=await call(auth+'/get-session');
  if(session?.user){
    const profile=document.createElement('p');
    profile.id='founder-profile';
    profile.textContent=session.user.name || session.user.email;
    if(session.user.image){
      let photo;
      try{photo=new URL(session.user.image);}catch{}
      if(photo?.protocol==='https:' && (photo.hostname==='avatars.githubusercontent.com' || photo.hostname.endsWith('.googleusercontent.com'))){
        const avatar=new Image(40,40);
        avatar.alt='';avatar.referrerPolicy='no-referrer';avatar.src=photo.href;
        avatar.style.cssText='border-radius:50%;vertical-align:middle;margin-right:.75rem';
        avatar.onerror=()=>avatar.remove();profile.prepend(avatar);
      }
    }
    el('title').after(profile);
  }
  for(const row of result.items){
    const card=document.createElement('article');const h=document.createElement('h2');h.textContent=row.name+' · '+row.status;card.append(h);
    for(const value of [row.reference,row.email,row.company,row.kind==='meeting'?row.meeting_date+' '+row.meeting_time+' (Philippine time)':row.scope,row.brief]){
      if(value){const line=document.createElement('p');line.textContent=value;card.append(line);}
    }
    const steps=row.kind==='meeting'?{requested:['confirmed','declined'],confirmed:['completed','declined']}:{requested:['reviewing','declined'],reviewing:['proposal','declined'],proposal:['accepted','declined']};
    for(const status of steps[row.status]||[])button('Mark '+status,async()=>{await admin('status',{id:row.id,version:row.version,status});await dashboard();},card);
    el('items').append(card);
  }
  if(!result.total)el('message').textContent='No requests yet.';
  if(page)button('Previous',async()=>{page-=50;await dashboard();});
  if(page+50<result.total)button('Next',async()=>{page+=50;await dashboard();});
}
for (const control of document.querySelectorAll('#providers [data-provider]')) {
  control.addEventListener('click', async () => {
    control.disabled = true;
    el('message').textContent = '';
    try {
      const email=el('email').value.trim();
      selectedProvider=control.dataset.provider;
      show('providerEmail');el('email').value=email;
      el('message').textContent='Verify your founder email before continuing to '+(selectedProvider==='github'?'GitHub.':'Google.');
      el('email').focus();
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
    if(access.state==='ready'){page=0;await dashboard();return;}
    if(access.state==='change_password' && credentials){
      pendingLogin=credentials;show('change');el('next').focus();return;
    }
    throw new Error(access.state==='change_password'?'Sign in with your temporary password to finish founder setup.':'Access is limited to approved founders.');
  } catch(error) {
    await call(auth+'/sign-out',{}).catch(()=>{});
    throw error;
  }
}
form.onsubmit=async event=>{
  event.preventDefault();el('submit').disabled=true;const email=el('email').value.trim(),password=el('password').value,otp=el('code').value;
  try{
    if(mode==='providerEmail'){
      await call(auth+'/email-otp/send-verification-otp',{email,type:'sign-in'});
      show('providerCode');el('email').value=email;
      el('message').textContent='Check your approved founder inbox for the sign-in code.';
    } else if(mode==='providerCode'){
      await call(auth+'/sign-in/email-otp',{email,otp});
      try {
        const access=await admin('access');
        if(access.state!=='ready')throw new Error('Use the email sign-in form to complete founder setup first. If you have no password, choose Set or reset password.');
        sessionStorage.setItem('founder-oauth-subject',(await call(auth+'/get-session')).user.id);
      } finally {await call(auth+'/sign-out',{});}
      await call(auth+'/sign-in/social',{provider:selectedProvider,callbackURL:location.origin+'/founders/?return=1',errorCallbackURL:location.origin+'/founders/?return=1'});
    } else if(mode==='login'){
      try { await call(auth+'/sign-in/email',{email,password}); }
      catch(error){
        if(error.code!=='EMAIL_NOT_VERIFIED') throw error;
        show('verify');el('email').value=email;
        el('message').textContent='Your email is not yet verified.';
        await call(auth+'/email-otp/send-verification-otp',{email,type:'email-verification'});
        el('message').textContent='Your email is not yet verified. Enter the code sent to your inbox.';
        return;
      }
      await enterPortal({email,password});
    }
    else if(mode==='change'){if(el('next').value!==el('confirm').value) throw new Error('The passwords must match.');
      await call(api+'founder-password',{email:pendingLogin.email,currentPassword:pendingLogin.password,newPassword:el('next').value});
      await call(auth+'/sign-out',{}).catch(()=>{});show('login');el('message').textContent='Sign in with your new password.';}
    else if(mode==='reset'){await call(auth+'/email-otp/request-password-reset',{email});show('code');el('email').value=email;el('message').textContent='Check your inbox for a reset code.';}
    else if(mode==='code'){if(el('next').value!==el('confirm').value) throw new Error('The passwords must match.');await call(auth+'/email-otp/reset-password',{email,otp,password:el('next').value});show('login');el('email').value=email;el('message').textContent='Your password was saved. Sign in with it.';}
    else if(mode==='verify'){await call(auth+'/email-otp/verify-email',{email,otp});show('login');}
  }catch(e){el('message').textContent=e.status===403?'Access requires a verified founder account and a changed temporary password.':e.message;}
  finally{el('submit').disabled=false;}
};
show('login');

async function finishSocialSignIn(){
  const expected=sessionStorage.getItem('founder-oauth-subject');
  sessionStorage.removeItem('founder-oauth-subject');
  try{
    const session=await call(auth+'/get-session');
    if(!expected||session?.user?.id!==expected)throw new Error('Choose the provider account linked to your approved founder email.');
    await enterPortal();
  }catch(error){
    await call(auth+'/sign-out',{}).catch(()=>{});
    el('message').textContent=error.status===403?'Access is limited to approved founders.':error.message;
  }finally{history.replaceState(null,'','/founders/');}
}
if(new URLSearchParams(location.search).has('return'))finishSocialSignIn();
