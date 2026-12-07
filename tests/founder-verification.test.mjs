import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createAuthClient} from '@neondatabase/auth';

// Exercise the portal submit handlers and the shipped Neon SDK with an isolated transport.
test('an issued password leads to an emailed code, then a mandatory password change', async t => {
  const email='pending@example.test';
  const temporary='synthetic-initial-password';
  const replacement='synthetic-new-password';
  let verified=false, signedIn=false, changed=false, sends=0, failDelivery=true;
  const transport=async (url, init={})=>{
    const path=new URL(url).pathname;
    const body=init.body ? JSON.parse(init.body) : {};
    if(path.endsWith('/get-session'))return Response.json(signedIn ? {user:{email},session:{token:'test-session'}} : null);
    if(path.endsWith('/sign-in/email')){
      assert.equal(body.email,email);
      if(body.password!==temporary)return Response.json({code:'INVALID_EMAIL_OR_PASSWORD'},{status:401});
      if(!verified)return Response.json({code:'EMAIL_NOT_VERIFIED'},{status:403});
      signedIn=true;
      return Response.json({user:{email},token:'test-session'});
    }
    if(path.endsWith('/send-verification-otp')){
      assert.deepEqual(body,{email,type:'email-verification'});
      sends++;
      if(failDelivery)return Response.json({message:'Unavailable'},{status:503});
      return Response.json({success:true});
    }
    if(path.endsWith('/verify-email')){
      assert.equal(body.email,email);
      if(body.otp!=='123456')return Response.json({code:'INVALID_OTP',message:'Invalid code'},{status:400});
      verified=true;
      return Response.json({status:true});
    }
    if(path.endsWith('/admin/access')){
      assert.ok(verified && signedIn);
      assert.equal(init.headers.Authorization,'Bearer test-session');
      return Response.json({state:'change_password'});
    }
    if(path.endsWith('/founder-password')){
      assert.ok(verified && signedIn);
      assert.deepEqual(body,{email,currentPassword:temporary,newPassword:replacement});
      changed=true;
      return Response.json({ok:true});
    }
    if(path.endsWith('/sign-out')){signedIn=false;return Response.json({success:true});}
    assert.fail('Unexpected request '+path);
  };
  t.mock.method(globalThis,'fetch',transport);

  const elements=new Map();
  function element(id){
    if(!elements.has(id))elements.set(id,{
      dataset:{},value:'',addEventListener(){},replaceChildren(){},append(){},focus(){},
      reset(){for(const field of ['email','password','code','next','confirm'])element(field).value='';},
      setCustomValidity(){},setAttribute(){}
    });
    return elements.get(id);
  }
  const document={body:element('body'),getElementById:id=>id==='founder-profile'?null:element(id),
    querySelector:element,querySelectorAll:()=>[],createElement:()=>({}),addEventListener(){}};
  const source=await readFile(new URL('../public/founders/portal.js',import.meta.url),'utf8');
  const ready=runInNewContext(source.replace(/^import [^\n]+;$/gm,''),{
    createAuthClient,document,fetch:transport,URL,URLSearchParams,location:{search:''},
    window:{addEventListener(){},STARAPPLE_CONFIG:{apiEndpoint:'https://api.example.test/inquiries'}}
  });
  await ready;
  const submit=()=>element('form').onsubmit({preventDefault(){}});
  const mode=()=>document.body.dataset.mode;
  element('email').value=email;
  element('password').value='incorrect';
  await submit();
  assert.equal(mode(),'login');
  assert.equal(sends,0);

  element('password').value=temporary;
  await submit();
  assert.equal(mode(),'verify');
  assert.equal(element('email').readOnly,true);
  assert.match(element('message').textContent,/could not send/);
  assert.equal(sends,1);
  failDelivery=false;
  await element('resend-code').onclick();
  assert.equal(sends,2);
  assert.match(element('message').textContent,/code sent to pending@example.test/);
  element('code').value='000000';
  await submit();
  assert.equal(mode(),'verify');
  assert.equal(changed,false);
  element('code').value='123456';
  await submit();
  assert.equal(mode(),'change');
  element('next').value=element('confirm').value=replacement;
  await submit();
  assert.equal(changed,true);
  assert.equal(mode(),'login');
  assert.equal(signedIn,false);
});
