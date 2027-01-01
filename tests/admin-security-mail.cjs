// Run actual dispatcher code against synthetic network responses. No messages sent.
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const token='b'.repeat(64), rescue='a'.repeat(64), owner='owner@example.invalid', recovery='rescue@example.invalid';
let handler, claimed=false, finished=[], sent=[], fail=false;
const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'anonymous-fixture',SUPABASE_SERVICE_ROLE_KEY:'service-fixture',RESEND_API_KEY:'mail-fixture'};
global.Deno={env:{get:k=>env[k]},serve:fn=>{handler=fn;}};
global.fetch=async (url,opts)=>{
 const u=new URL(url), body=opts.body?JSON.parse(opts.body):{};
 if(u.origin==='https://api.resend.com'&&u.pathname==='/emails'){
   assert.equal(opts.headers.Authorization,'Bearer mail-fixture');
   sent.push(body);return Response.json(fail?{error:'simulated failure'}:{id:'test-mail-id'},{status:fail?503:200});
 }
 assert.equal(u.origin,'https://fixture.invalid');
 if(u.pathname==='/auth/v1/user')return Response.json({id:'synthetic-user'});
 assert.equal(opts.headers.Authorization,'Bearer service-fixture');
 if(u.pathname.endsWith('/mx_admin_claim_owner_mail')){
   if(claimed||body.p_token!==token)return Response.json({error:'denied'},{status:403});
   claimed=true;return Response.json({email:owner});
 }
 if(u.pathname.endsWith('/mx_admin_finish_owner_mail')){
   assert.equal(body.p_token,token);finished.push(body.p_accepted);return Response.json(true);
 }
 if(u.pathname.endsWith('/mx_admin_issue_recovery')){
   assert.equal(body.p_user,'synthetic-user');return Response.json({email:recovery,code:rescue});
 }
 throw Error('Unexpected fixture request');
};
async function invoke(body,headers={}){
 const r=await handler(new Request('https://fixture.invalid/functions/v1/admin-security',{method:'POST',headers,body:JSON.stringify(body)}));
 const t=await r.text();assert(!t.includes(token)&&!t.includes(rescue));return {status:r.status,data:JSON.parse(t)};
}
(async()=>{
 await import(pathToFileURL(path.resolve(__dirname,'../supabase/functions/admin-security/index.ts')).href);
 assert(handler);
 assert.equal((await invoke({action:'bootstrap_delivery',token}, {origin:'https://micursox.cl'})).status,403);
 assert.equal((await invoke({action:'bootstrap_delivery',token,to:'attacker@example.invalid'})).status,200);
 assert.equal(sent[0].to[0],owner);
 assert(sent[0].html.includes('#invite='+token)&&sent[0].text.includes('#invite='+token));
 assert.equal((await invoke({action:'bootstrap_delivery',token})).status,400);
 assert.equal(sent.length,1);
 assert.equal((await invoke({action:'recovery',invite_token:null},{authorization:'Bearer user-fixture',origin:'https://micursox.cl'})).status,200);
 assert.equal(sent[1].to[0],recovery);assert(sent[1].text.includes(rescue)&&!sent[1].text.includes(token));
 fail=true;claimed=false;
 assert.equal((await invoke({action:'bootstrap_delivery',token})).status,400);
 assert.deepEqual(finished,[true,false]);
 assert.equal((await invoke({action:'recovery',invite_token:null},{authorization:'Bearer user-fixture'})).status,400);
 console.log('PASS: real dispatcher, synthetic mail provider: bound addresses, replay denial, failure status and no code in response.');
})().catch(e=>{console.error(e.message);process.exit(1)});
