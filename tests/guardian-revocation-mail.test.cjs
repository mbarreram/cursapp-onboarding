const { test, before } = require('node:test');
const assert = require('node:assert/strict');
let handler;
const token='a'.repeat(64);
const fakeEvent={event_id:'b1000000-0000-4000-8000-000000000031',recipient_email:'revoked@example.test',
  recipient_name:'Cuenta <Sintética>',student_name:'Alumno & Prueba',school_name:'Colegio Sintético',
  course_name:'7°D 2026',revoked_at:'2026-12-17T12:00:00Z'};
before(async()=>{
  global.Deno={env:{get:key=>({SUPABASE_URL:'https://synthetic.invalid',SUPABASE_SERVICE_ROLE_KEY:'test-service',
    RESEND_API_KEY:'test-mail',GUARDIAN_MAIL_ENDPOINT:'https://mail.invalid'})[key]},serve:fn=>{handler=fn}};
  await import('../supabase/functions/guardian-revocation-mail/index.ts');
});
function setup({claim=fakeEvent, mailStatus=200, mailId='mail-1', networkError=false, finish=true}={}){
  const calls=[];
  global.fetch=async(url,options)=>{
    calls.push({url,options,body:JSON.parse(options.body)});
    if(url.endsWith('/mx_guardian_claim_revocation_mail'))return Response.json(claim);
    if(url.endsWith('/mx_guardian_finish_revocation_mail'))return Response.json(finish);
    if(url==='https://mail.invalid'){
      if(networkError)throw Error('network error');
      return Response.json(mailId?{id:mailId}:{}, {status:mailStatus});
    }
    throw Error('unexpected network');
  };
  const send=(body={token})=>handler(new Request('https://worker.invalid',{method:'POST',body:JSON.stringify(body)}));
  return {calls,send};
}
test('invalid or replayed token never sends an email',async()=>{
  const invalid=setup();
  assert.equal((await invalid.send({token:'bad'})).status,403);
  assert.equal(invalid.calls.length,0);
  const rejected=setup({claim:null});
  assert.equal((await rejected.send()).status,403);
  assert.equal(rejected.calls.length,1);
});
test('institutional HTML and text, recipient solely from database, stable event key',async()=>{
  const t=setup();
  assert.equal((await t.send({token,email:'attacker@example.test',student_name:'Injected'})).status,200);
  const mail=t.calls[1];
  assert.deepEqual(mail.body.to,['revoked@example.test']);
  assert.equal(mail.options.headers['Idempotency-Key'],'guardian-revocation/'+fakeEvent.event_id);
  assert.match(mail.body.html,/micursox-compact\.svg/);
  assert.match(mail.body.html,/Cuenta &lt;Sintética&gt;/);
  assert.match(mail.body.html,/Alumno &amp; Prueba/);
  assert.match(mail.body.text,/7°D 2026/);
  assert.doesNotMatch(JSON.stringify(mail.body),/attacker@example.test|Injected|test-service/);
  assert.equal(t.calls[2].body.p_result,'accepted');
  assert.equal(t.calls[2].body.p_provider_id,'mail-1');
});
test('transient provider/network failures are retried with exactly the same key',async()=>{
  const keys=[];
  for(const options of [{mailStatus:503},{mailStatus:429},{networkError:true},{mailId:null}]){
    const t=setup(options);
    assert.equal((await t.send()).status,202);
    assert.equal(t.calls[2].body.p_result,'retry');
    keys.push(t.calls[1].options.headers['Idempotency-Key']);
  }
  assert.equal(new Set(keys).size,1);
});
test('permanent rejection remains failed and never reverses the link',async()=>{
  const t=setup({mailStatus:400});
  assert.equal((await t.send()).status,202);
  assert.equal(t.calls[2].body.p_result,'failed');
  assert.equal(t.calls.length,3);
});
test('failure to acknowledge delivery is not reported as success',async()=>{
  const t=setup({finish:false});
  assert.equal((await t.send()).status,503);
});
