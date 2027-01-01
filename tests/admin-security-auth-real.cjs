// Isolated Supabase Auth + PostgREST + PostgreSQL, no production credentials.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {API_URL,ANON_KEY,SERVICE_ROLE_KEY,DB_URL}=process.env;
const {execFileSync}=require('node:child_process');
if (!API_URL || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(API_URL) || !ANON_KEY || !SERVICE_ROLE_KEY) throw Error('Local Supabase only');
const base=API_URL.replace(/\/$/,'');
const email='owner@example.invalid', pwd='Synthetic!testPassword12';
async function call(path,body,bearer=ANON_KEY,{status=200,method='POST'}={}){
 const r=await fetch(base+path,{method,headers:{apikey:bearer===SERVICE_ROLE_KEY?SERVICE_ROLE_KEY:ANON_KEY,Authorization:'Bearer '+bearer,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const t=await r.text();
 let errorCode='';try{const err=JSON.parse(t);errorCode=err?.error_code||err?.code||'';}catch{}
 assert(Array.isArray(status)?status.includes(r.status):status===r.status,path+' status '+r.status+' '+errorCode);
 return t?JSON.parse(t):null;
}
const rpc=(name,body,bearer,options)=>call('/rest/v1/rpc/'+name,body,bearer,options);
function totp(secret){
 let bits=0,val=0,bytes=[];
 for(const ch of secret.toUpperCase().replace(/=+$/,'')){const n='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch);assert(n>=0);val=(val<<5)|n;bits+=5;if(bits>=8){bytes.push((val>>>(bits-8))&255);bits-=8;}}
 const msg=Buffer.alloc(8);msg.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
 const h=crypto.createHmac('sha1',Buffer.from(bytes)).update(msg).digest(),offset=h[h.length-1]&15;
 return String((h.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');
}
(async()=>{
 const user=await call('/auth/v1/admin/users',{email,password:pwd,email_confirm:true},SERVICE_ROLE_KEY,{status:[200,201]});
 const id=user.id;
 assert(id);
 const session=await call('/auth/v1/token?grant_type=password',{email,password:pwd});
 const a1=session.access_token;
 // PostgREST asynchronously reloads its schema after NOTIFY. Poll only a
 // read-only status endpoint before issuing any single-use invitation.
 let ready=false;
 for(let attempt=0;attempt<20;attempt++){
   const r=await rpc('mx_admin_status',{},a1,{status:[200,404]});
   if(r?.role==='none'){ready=true;break;}
   await new Promise(resolve=>setTimeout(resolve,1000));
 }
 assert(ready,'PostgREST schema not ready after reload');
 const inviter=await rpc('mx_admin_issue_owner',{p_email:email,p_recovery:'rescue@example.invalid'},SERVICE_ROLE_KEY);
 const claim=await rpc('mx_admin_claim',{p_token:inviter.token},a1);
 assert.equal(claim.role,'super_admin');
 assert.equal(await rpc('is_admin',{},a1),false);
 const en=await call('/auth/v1/factors',{factor_type:'totp',friendly_name:'MiCursoX Admin'},a1,{status:[200,201]});
 assert(en.id&&en.totp.secret&&en.totp.qr_code);
 const rescue=await rpc('mx_admin_issue_recovery',{p_user:id,p_invite_token:inviter.token},SERVICE_ROLE_KEY);
 assert.equal(await rpc('mx_admin_verify_recovery',{p_code:rescue.code},a1),false);
 const challenge=await call('/auth/v1/factors/'+en.id+'/challenge',{},a1,{status:[200,201]});
 const code=totp(en.totp.secret);
 const verified=await call('/auth/v1/factors/'+en.id+'/verify',{challenge_id:challenge.id,code},a1);
 const a2=verified.access_token;
 assert(a2);
 assert.equal(await rpc('mx_admin_verify_recovery',{p_code:rescue.code},a2),true);
 assert.equal((await rpc('mx_admin_activate',{p_token:inviter.token},a2)).active,true);
 assert.equal(await rpc('is_admin',{},a2),true);
 assert.equal(await rpc('is_admin',{},a1),false);
 const status=await rpc('mx_admin_status',{},a2);
 assert.equal(status.factor_id,en.id);
 assert.equal(status.factor_available,true);
 assert.equal(await rpc('mx_admin_cutover',{},a2),true);
 const again=await call('/auth/v1/token?grant_type=password',{email,password:pwd});
 assert.equal(await rpc('is_admin',{},again.access_token),false);
 // Wait for a new TOTP window so this also works with replay protection.
 await new Promise(resolve=>setTimeout(resolve,31000-(Date.now()%30000)));
 const ch2=await call('/auth/v1/factors/'+en.id+'/challenge',{},again.access_token,{status:[200,201]});
 const v2=await call('/auth/v1/factors/'+en.id+'/verify',{challenge_id:ch2.id,code:totp(en.totp.secret)},again.access_token);
 assert.equal(await rpc('is_admin',{},v2.access_token),true);
 console.log('PASS: real local Auth enrolment, TOTP, AAL2, rescue, exact factor, renewed password login, cutover.');
 // Platform operator is independent from the web app and service-role API.
 assert(/^postgres(?:ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost):\d+\//.test(DB_URL||''),'local operator DB only');
 assert(/^[0-9a-f-]{36}$/.test(id));
 await rpc('mx_admin_complete_factor_recovery',{},v2.access_token,{status:403});
 const operator=execFileSync('psql',[DB_URL,'-XAt','-v','ON_ERROR_STOP=1','-c',
  "select admin_security_api.open_factor_recovery('"+id+"'::uuid,'ISOLATED-CASE-001')"],{encoding:'utf8'}).trim();
 assert(/^[0-9a-f-]{36}$/.test(operator));
 assert.equal(await rpc('is_admin',{},v2.access_token),false);
 assert.equal((await rpc('mx_admin_status',{},v2.access_token)).factor_recovery_pending,true);
 // Use the actual GoTrue administrative MFA API as the trusted operator.
 await call('/auth/v1/admin/users/'+id+'/factors/'+en.id,undefined,SERVICE_ROLE_KEY,{method:'DELETE',status:[200,204]});
 const login3=await call('/auth/v1/token?grant_type=password',{email,password:pwd});
 const a3=login3.access_token;
 assert.equal((await rpc('mx_admin_status',{},a3)).factor_recovery_ready,true);
 assert.equal(await rpc('is_admin',{},a3),false);
 const replacement=await call('/auth/v1/factors',{factor_type:'totp',friendly_name:'MiCursoX Replacement'},a3,{status:[200,201]});
 assert.notEqual(replacement.id,en.id);
 const ch3=await call('/auth/v1/factors/'+replacement.id+'/challenge',{},a3,{status:[200,201]});
 const v3=await call('/auth/v1/factors/'+replacement.id+'/verify',{challenge_id:ch3.id,code:totp(replacement.totp.secret)},a3);
 const a4=v3.access_token;
 assert.equal(await rpc('is_admin',{},a4),false);
 await rpc('mx_admin_complete_factor_recovery',{},a4,{status:403});
 const rescue2=await rpc('mx_admin_issue_recovery',{p_user:id,p_invite_token:null},SERVICE_ROLE_KEY);
 assert.equal(await rpc('mx_admin_verify_recovery',{p_code:rescue2.code},a4),true);
 assert.equal(await rpc('mx_admin_complete_factor_recovery',{},a4),true);
 assert.equal((await rpc('mx_admin_status',{},a4)).factor_id,replacement.id);
 assert.equal(await rpc('is_admin',{},a4),true);
 await rpc('mx_admin_complete_factor_recovery',{},a4,{status:403});
 console.log('PASS: real lost-device recovery, operator-only case, deletion through Auth API, original device denied, new factor and fresh rescue required.');
})().catch(e=>{ console.error(e.message);process.exit(1); });
