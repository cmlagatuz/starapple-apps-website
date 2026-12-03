const auth='https://ep-solitary-block-bhb0oebn.neonauth.c-10.eu-central-1.aws.neon.tech/starapple/auth';
const api=new URL('.',window.STARAPPLE_CONFIG.apiEndpoint).href;
const el=id=>document.getElementById(id);
const form=document.querySelector('form');
let mode, page=0;
async function call(url,body,headers={}) {
  const response=await fetch(url,{method:body?'POST':'GET',credentials:url.startsWith(auth)?'include':'omit',cache:'no-store',headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  if(!response.ok) {const err=new Error('Request failed. Check your details and try again.');err.status=response.status;throw err;}
  return response.json();
}
function button(label,fn,parent=el('actions')){
  const b=document.createElement('button');b.type='button';b.textContent=label;
  b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){el('message').textContent=e.message;}finally{b.disabled=false;}};parent.append(b);
}
const titles={login:'Log in to StarApple',change:'Change your temporary password',reset:'Request a password reset',code:'Reset password',verify:'Verify your email',dashboard:'Appointments and quotes'};
function show(next){
  document.getElementById('founder-profile')?.remove();
  document.body.dataset.mode=next;
  el('social').hidden=next!=='login';el('forgot').hidden=next!=='login';
  el('providers').replaceChildren();el('password').type='password';el('reveal').setAttribute('aria-pressed','false');el('reveal').setAttribute('aria-label','Show password');
  mode=next;form.reset();form.hidden=next==='dashboard';el('title').textContent=titles[next];el('message').textContent='';el('items').replaceChildren();el('actions').replaceChildren();
  for(const [label,id,modes] of [['current','password',['login','change']],['new','next',['change','code']],['codeLabel','code',['code','verify']]]){
    el(label).hidden=!modes.includes(next);el(id).disabled=el(label).hidden;el(id).required=!el(label).hidden;
  }
  el('submit').textContent=next==='login'?'Log in':titles[next];
  if(next==='login'){
    for(const provider of ['google','github']){
      button(provider==='google'?'Google':'GitHub',async()=>{
        const {url}=await call(auth+'/sign-in/social',{provider,callbackURL:location.origin+'/founders/?return=1',disableRedirect:true}).catch(error=>{
          if(provider==='github' && [400,404].includes(error.status)) throw new Error('GitHub sign-in is unavailable. Use Google or your founder email.');
          throw error;
        });
        const dest=new URL(url);
        if(dest.protocol!=='https:' || !['accounts.google.com','github.com',new URL(auth).hostname].includes(dest.hostname)) throw new Error('Unexpected sign-in destination.');
        location.assign(dest.href);
      },el('providers'));
      const icon=document.createElement('img');icon.src='/founders/'+provider+'.svg';icon.width=16;icon.height=16;icon.alt='';el('providers').lastElementChild.prepend(icon);
    }
    button('First sign-in · change password',()=>show('change'));
    button('Verify email',async()=>{if(!el('email').reportValidity())return;const email=el('email').value;await call(auth+'/email-otp/send-verification-otp',{email,type:'email-verification'});show('verify');el('email').value=email;});
  } else if(next==='dashboard')button('Sign out',async()=>{try{await call(auth+'/sign-out',{});}finally{show('login');}});
  else button('Back to sign-in',()=>show('login'));
}
async function admin(path,body){
  const {token}=await call(auth+'/token');return call(api+'admin/'+path,body,{Authorization:'Bearer '+token});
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
el('forgot').onclick=()=>show('reset');
el('reveal').onclick=()=>{
  const visible=el('password').type==='password';
  el('password').type=visible?'text':'password';
  el('reveal').setAttribute('aria-pressed',String(visible));
  el('reveal').setAttribute('aria-label',visible?'Hide password':'Show password');
};
form.onsubmit=async event=>{
  event.preventDefault();el('submit').disabled=true;const email=el('email').value.trim(),password=el('password').value,otp=el('code').value;
  try{
    if(mode==='login'){await call(auth+'/sign-in/email',{email,password});page=0;await dashboard();}
    else if(mode==='change'){await call(api+'founder-password',{email,currentPassword:password,newPassword:el('next').value});show('login');el('message').textContent='Sign in with your new password.';}
    else if(mode==='reset'){await call(auth+'/email-otp/request-password-reset',{email});show('code');el('email').value=email;el('message').textContent='Check your inbox for a reset code.';}
    else if(mode==='code'){await call(auth+'/email-otp/reset-password',{email,otp,password:el('next').value});show('login');}
    else if(mode==='verify'){await call(auth+'/email-otp/verify-email',{email,otp});show('login');}
  }catch(e){el('message').textContent=e.status===403?'Access requires a verified founder account and a changed temporary password.':e.message;}
  finally{el('submit').disabled=false;}
};
show('login');

if(new URLSearchParams(location.search).has('return')){history.replaceState(null,'','/founders/');dashboard().catch(()=>{el('message').textContent='Sign-in requires an approved founder account with first-login setup complete.';});}
